import { HOUSEHOLD_MAX_MEMBERS, INVITE_TTL_MS } from '@prato/domain';
import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseInviteEmail } from '../routes/invite.ts';
import { acceptInvite, type AcceptUser, hasOpenInviteFor, inviteOps } from './invites.ts';
import { hashInviteToken, newInviteToken } from './invite-token.ts';
import type { Scope } from './scoped.ts';
import { seedAuthUser, seedHouseholds, type SeededHouseholds } from './test/fixtures.ts';
import { createTestDb, type TestDb } from './test/pglite.ts';
import { scopeForPerson } from './test/scope.ts';

const RUNS = { numRuns: 100, seed: 12_013 } as const;
const T0 = Date.parse('2026-06-01T10:00:00.000Z');
const ALLOWED = ['a@example.com', 'b@example.com', 'c@example.com', 'd@example.com'];

let t: TestDb;
let ids: SeededHouseholds;
let nowMs = T0;
const clock = () => new Date(nowMs);
let owners: { a: Scope; c: Scope };
let partnerB: Scope;
let newcomers: { b: AcceptUser; d: AcceptUser };

beforeAll(async () => {
  t = await createTestDb();
  const userB = await seedAuthUser(t.db, 'b@example.com', 'Pessoa B');
  ids = await seedHouseholds(t.db);
  partnerB = await scopeForPerson(t.db, ids.personB);
  // H1 keeps only its owner, so B (allowlisted, no person) is a second newcomer next to D.
  await t.query(`delete from nutrition_profile where person_id = '${ids.personB}'`);
  await t.query(`delete from person where id = '${ids.personB}'`);
  owners = {
    a: await scopeForPerson(t.db, ids.personA),
    c: await scopeForPerson(t.db, ids.personC),
  };
  newcomers = {
    b: { id: userB, email: 'b@example.com', name: 'Pessoa B' },
    d: { id: await seedAuthUser(t.db), email: 'd@example.com', name: 'Pessoa D' },
  };
});
afterAll(async () => {
  await t.close();
});

async function reset(): Promise<void> {
  nowMs = T0;
  await t.query('delete from household_invite');
  await t.query(`delete from person where id not in ('${ids.personA}', '${ids.personC}')`);
}

describe('defence in depth', () => {
  it('a partner scope gets FORBIDDEN_ROLE / null without any SQL', async () => {
    const spies = (['select', 'insert', 'update', 'transaction', 'execute'] as const).map((m) =>
      vi.spyOn(t.db, m),
    );
    const ops = inviteOps(t.db, partnerB, clock);
    expect(await ops.create('d@example.com')).toEqual({ ok: false, code: 'FORBIDDEN_ROLE' });
    expect(await ops.revoke()).toEqual({ ok: false, code: 'FORBIDDEN_ROLE' });
    expect(await ops.current()).toBeNull();
    for (const s of spies) expect(s).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('hasOpenInviteFor is exact on expiry and ignores final invites', async () => {
    await reset();
    const r = await inviteOps(t.db, owners.c, clock).create('d@example.com');
    expect(r.ok).toBe(true);
    const at = (ms: number) => hasOpenInviteFor(t.db, 'd@example.com', new Date(ms));
    expect(await at(T0 + INVITE_TTL_MS - 1)).toBe(true);
    expect(await at(T0 + INVITE_TTL_MS)).toBe(false);
    expect(await hasOpenInviteFor(t.db, 'b@example.com', new Date(T0))).toBe(false);
    await inviteOps(t.db, owners.c, clock).revoke();
    expect(await at(T0)).toBe(false);
  });
});

type Owner = 'a' | 'c';
type Newcomer = 'b' | 'd';
type Step =
  | { kind: 'create'; owner: Owner; email: string }
  | { kind: 'revoke'; owner: Owner }
  | { kind: 'accept'; who: Newcomer; token: 'latestH1' | 'latestH2' | 'stale' | 'forged' | 'junk' }
  | { kind: 'advance'; ms: number };

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  fc.record({
    kind: fc.constant('create' as const),
    owner: fc.constantFrom<Owner>('a', 'c'),
    email: fc.constantFrom(...ALLOWED, ' D@Example.com ', 'e@example.com', 'nope', ''),
  }),
  fc.record({ kind: fc.constant('revoke' as const), owner: fc.constantFrom<Owner>('a', 'c') }),
  fc.record({
    kind: fc.constant('accept' as const),
    who: fc.constantFrom<Newcomer>('b', 'd'),
    token: fc.constantFrom('latestH1', 'latestH2', 'stale', 'forged', 'junk'),
  }),
  fc.record({
    kind: fc.constant('advance' as const),
    ms: fc.oneof(fc.integer({ min: 0, max: 3600_000 }), fc.constant(INVITE_TTL_MS)),
  }),
);

/** Every row of one household (household, its persons and invites), as comparable JSON. */
async function householdRows(h: string): Promise<string> {
  const rows = await t.query(
    `select 'h' as k, to_jsonb(x) as r from household x where id = '${h}'
     union all select 'p', to_jsonb(x) from person x where household_id = '${h}'
     union all select 'i', to_jsonb(x) from household_invite x where household_id = '${h}'
     order by 1, 2`,
  );
  return JSON.stringify(rows);
}

async function checkInvariants(): Promise<void> {
  const open = await t.query<{ n: number }>(
    `select count(*)::int as n from household_invite
     where accepted_at is null and revoked_at is null group by household_id`,
  );
  for (const r of open) expect(r.n).toBeLessThanOrEqual(1);
  const sizes = await t.query<{ n: number }>(
    'select count(*)::int as n from person group by household_id',
  );
  for (const r of sizes) expect(r.n).toBeLessThanOrEqual(HOUSEHOLD_MAX_MEMBERS);
  const joined = await t.query<{ n: number }>(
    `select (select count(*)::int from household_invite i
             where i.accepted_by_person_id = p.id and i.household_id = p.household_id) as n
     from person p where p.id not in ('${ids.personA}', '${ids.personC}')`,
  );
  for (const r of joined) expect(r.n).toBe(1);
}

describe('I1 invite sequences', () => {
  it('keep one open invite, ≤ 2 members, one invite per joiner, and other households intact', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(stepArb, { minLength: 1, maxLength: 10 }), async (steps) => {
        await reset();
        const latest: Partial<Record<'latestH1' | 'latestH2', string>> = {};
        const stale: string[] = [];
        for (const step of steps) {
          const homes = { a: ids.h1, c: ids.h2 } as const;
          const before = {
            [ids.h1]: await householdRows(ids.h1),
            [ids.h2]: await householdRows(ids.h2),
          };
          let touched: string | null = null;
          if (step.kind === 'create') {
            const parsed = parseInviteEmail(
              { email: step.email },
              `${step.owner}@example.com`,
              ALLOWED,
            );
            if (parsed.ok) {
              const r = await inviteOps(t.db, owners[step.owner], clock).create(parsed.email);
              touched = homes[step.owner];
              if (r.ok) {
                const key = step.owner === 'a' ? 'latestH1' : 'latestH2';
                const prev = latest[key];
                if (prev) stale.push(prev);
                latest[key] = r.token;
              }
            }
          } else if (step.kind === 'revoke') {
            await inviteOps(t.db, owners[step.owner], clock).revoke();
            touched = homes[step.owner];
          } else if (step.kind === 'accept') {
            const token =
              step.token === 'stale'
                ? stale[0]
                : step.token === 'forged'
                  ? newInviteToken()
                  : step.token === 'junk'
                    ? 'not-a-token'
                    : latest[step.token];
            const r = await acceptInvite(t.db, newcomers[step.who], { token }, clock);
            if (r.ok) touched = r.household.id;
          } else {
            nowMs += step.ms;
          }
          await checkInvariants();
          for (const h of [ids.h1, ids.h2]) {
            if (h !== touched) expect(await householdRows(h)).toBe(before[h]);
          }
        }
      }),
      RUNS,
    );
  }, 120_000);
});

describe('AC8 accept race at the transaction level', () => {
  it('two concurrent accepts of one token: exactly one ok, one uniform failure', async () => {
    await reset();
    const r = await inviteOps(t.db, owners.c, clock).create('d@example.com');
    if (!r.ok) throw new Error('create failed');
    const results = await Promise.all([
      acceptInvite(t.db, newcomers.d, { token: r.token }, clock),
      acceptInvite(t.db, newcomers.d, { token: r.token }, clock),
    ]);
    expect(results.filter((x) => x.ok)).toHaveLength(1);
    expect(results.filter((x) => !x.ok)).toEqual([{ ok: false }]);
    const persons = await t.query(`select 1 from person where user_id = '${newcomers.d.id}'`);
    expect(persons).toHaveLength(1);
  });
});

describe('token storage', () => {
  it('stores only the hash of the returned token', async () => {
    await reset();
    const r = await inviteOps(t.db, owners.c, clock).create('d@example.com');
    if (!r.ok) throw new Error('create failed');
    const rows = await t.query<Record<string, unknown>>('select * from household_invite');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.token_hash).toBe(hashInviteToken(r.token));
    expect(JSON.stringify(rows)).not.toContain(r.token);
  });
});
