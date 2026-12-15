/**
 * Contract tests for household invites (spec 012a AC2–AC10 and Privacy), through `app.request()`
 * on pglite with a fake clock. One app instance with the synthetic allowlist {a, b, c, d}; A and B
 * share H1 (full), C owns H2, D is signed up with no person.
 */
import { INVITE_TTL_MS } from '@prato/domain';
import fc from 'fast-check';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestAuthApp, sessionCookie, USER_A, USER_B } from '../auth/test/harness.ts';
import { hashInviteToken, newInviteToken } from '../db/invite-token.ts';
import { seedHouseholds, type SeededHouseholds } from '../db/test/fixtures.ts';
import { createTestDb, type TestDb } from '../db/test/pglite.ts';
import { api, type ApiOpts, USER_C, userIdOf } from '../http/test/api.ts';

const USER_D = { email: 'd@example.com', name: 'Pessoa D', password: 'senha-sintetica-D4' };
const ALLOWED = [USER_A.email, USER_B.email, USER_C.email, USER_D.email];
const T0 = Date.parse('2026-06-01T10:00:00.000Z');
const TOKEN_URL = /^https:\/\/prato\.example\/convite#([A-Za-z0-9_-]{43})$/;

type Who = 'a' | 'b' | 'c' | 'd';

let t: TestDb;
let ids: SeededHouseholds;
let nowMs = T0;
let app: ReturnType<typeof createTestAuthApp>['app'];
let cookies: Record<Who, string>;
let users: Record<Who, string>;

beforeEach(async () => {
  nowMs = T0;
  t = await createTestDb();
  const h = createTestAuthApp(t.db, { allowedEmails: ALLOWED }, { clock: () => new Date(nowMs) });
  app = h.app;
  const all = { a: USER_A, b: USER_B, c: USER_C, d: USER_D } as const;
  const c: Partial<Record<Who, string>> = {};
  const u: Partial<Record<Who, string>> = {};
  for (const who of ['a', 'b', 'c', 'd'] as const) {
    c[who] = sessionCookie(await h.signUp(all[who])) ?? '';
    if (!c[who]) throw new Error('sign-up failed');
    u[who] = await userIdOf(t.db, all[who].email);
  }
  cookies = c as Record<Who, string>;
  users = u as Record<Who, string>;
  ids = await seedHouseholds(t.db, { users: { a: users.a, b: users.b, c: users.c } });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
});

function req(who: Who, method: string, path: string, opts: Omit<ApiOpts, 'cookie'> = {}) {
  return api(app, method, path, { ...opts, cookie: cookies[who] });
}

async function createInvite(who: Who, email: string = USER_D.email) {
  const res = await req(who, 'POST', '/api/household/invite', { body: { email } });
  const body = (await res.clone().json()) as { url?: string; expiresAt?: string; code?: string };
  const token = body.url ? (TOKEN_URL.exec(body.url)?.[1] ?? null) : null;
  return { res, body, token };
}

async function tokenFor(who: Who, email: string = USER_D.email): Promise<string> {
  const { res, token } = await createInvite(who, email);
  if (res.status !== 201 || !token) throw new Error(`create failed: ${String(res.status)}`);
  return token;
}

function accept(who: Who, body: unknown, raw?: string): Promise<Response> {
  if (raw !== undefined) {
    return Promise.resolve(
      app.request('https://prato.example/api/invites/accept', {
        method: 'POST',
        headers: { origin: 'https://prato.example', cookie: cookies[who] },
        body: raw,
      }),
    );
  }
  return req(who, 'POST', '/api/invites/accept', body === undefined ? {} : { body });
}

/** Inserts an open invite for H1 directly (H1 is full, so the API would answer HOUSEHOLD_FULL). */
async function seedH1Invite(email = USER_D.email): Promise<string> {
  const token = newInviteToken();
  await t.query(
    `insert into household_invite (household_id, created_by_person_id, email, token_hash, expires_at)
     values ('${ids.h1}', '${ids.personA}', '${email}', '${hashInviteToken(token)}',
             '${new Date(T0 + INVITE_TTL_MS).toISOString()}')`,
  );
  return token;
}

/** Every app-data row (households, persons, profiles, invites), for snapshot diffs. */
async function snapshot(where: { h?: string } = {}): Promise<string> {
  const h = where.h ? `'${where.h}'` : null;
  const rows = await t.query(
    `select 'h' as k, to_jsonb(x) as r from household x ${h ? `where id = ${h}` : ''}
     union all select 'p', to_jsonb(x) from person x ${h ? `where household_id = ${h}` : ''}
     union all select 'n', to_jsonb(n) from nutrition_profile n
       ${h ? `join person p on p.id = n.person_id where p.household_id = ${h}` : ''}
     union all select 'i', to_jsonb(x) from household_invite x
       ${h ? `where household_id = ${h}` : ''}
     order by 1, 2`,
  );
  return JSON.stringify(rows);
}

async function invites(h: string) {
  return t.query<{
    email: string;
    token_hash: string;
    expires_at: Date;
    accepted_at: Date | null;
    revoked_at: Date | null;
    accepted_by_person_id: string | null;
  }>(`select * from household_invite where household_id = '${h}' order by created_at, id`);
}

async function openCount(h: string): Promise<number> {
  const [r] = await t.query<{ n: number }>(
    `select count(*)::int as n from household_invite
     where household_id = '${h}' and accepted_at is null and revoked_at is null`,
  );
  return r?.n ?? 0;
}

async function memberCount(h: string): Promise<number> {
  const [r] = await t.query<{ n: number }>(
    `select count(*)::int as n from person where household_id = '${h}'`,
  );
  return r?.n ?? 0;
}

async function expectJson(res: Response, status: number, body: unknown): Promise<void> {
  expect(res.status).toBe(status);
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(await res.json()).toEqual(body);
}

describe('AC2 create', () => {
  it('returns 201 { url, expiresAt } and stores only the hash and the normalized email', async () => {
    const { res, body, token } = await createInvite('c', '  D@Example.COM ');
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(Object.keys(body).sort()).toEqual(['expiresAt', 'url']);
    expect(body.expiresAt).toBe(new Date(T0 + INVITE_TTL_MS).toISOString());
    expect(token).not.toBeNull();
    const [row, ...rest] = await invites(ids.h2);
    expect(rest).toEqual([]);
    expect(row?.email).toBe('d@example.com');
    expect(row?.token_hash).toBe(hashInviteToken(token ?? ''));
    expect(row?.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.expires_at.getTime()).toBe(T0 + INVITE_TTL_MS);
    expect(JSON.stringify(await t.query('select * from household_invite'))).not.toContain(token);
  });

  it('takes the url host from config, never from Host or X-Forwarded-Host', async () => {
    const res = await req('c', 'POST', '/api/household/invite', {
      body: { email: USER_D.email },
      headers: { host: 'evil.example', 'x-forwarded-host': 'evil.example' },
    });
    expect(res.status).toBe(201);
    expect(((await res.json()) as { url: string }).url).toMatch(TOKEN_URL);
  });

  it('a new create revokes the open invite in the same transaction', async () => {
    await tokenFor('c');
    nowMs += 1000;
    await tokenFor('c', USER_B.email);
    const [first, second] = await invites(ids.h2);
    expect(first?.revoked_at?.getTime()).toBe(T0 + 1000);
    expect(second?.revoked_at).toBeNull();
    expect(await openCount(ids.h2)).toBe(1);
  });
});

describe('AC3 create rejections, in order, writing nothing', () => {
  it('a partner gets FORBIDDEN_ROLE before the body is parsed', async () => {
    const before = await snapshot();
    for (const body of [{ email: USER_D.email }, { email: 5 }, 'nope', undefined]) {
      const res = await req('b', 'POST', '/api/household/invite', { body });
      await expectJson(res, 403, { code: 'FORBIDDEN_ROLE' });
    }
    expect(await snapshot()).toBe(before);
  });

  it.each([
    ['missing body', undefined],
    ['non-object', 'd@example.com'],
    ['no email', {}],
    ['non-string', { email: 42 }],
    ['malformed', { email: 'not-an-email' }],
    ['over 254 characters', { email: `${'x'.repeat(243)}@example.com` }],
  ])('INVITE_EMAIL_INVALID for %s', async (_label, body) => {
    const before = await snapshot();
    const res = await req('c', 'POST', '/api/household/invite', body === undefined ? {} : { body });
    await expectJson(res, 400, { code: 'INVITE_EMAIL_INVALID' });
    expect(await snapshot()).toBe(before);
  });

  it('INVITE_EMAIL_SELF after normalization', async () => {
    const res = await req('c', 'POST', '/api/household/invite', {
      body: { email: ' C@EXAMPLE.com' },
    });
    await expectJson(res, 400, { code: 'INVITE_EMAIL_SELF' });
  });

  it('INVITE_EMAIL_NOT_ALLOWED outside the allowlist', async () => {
    const before = await snapshot();
    const res = await req('c', 'POST', '/api/household/invite', {
      body: { email: 'e@example.com' },
    });
    await expectJson(res, 400, { code: 'INVITE_EMAIL_NOT_ALLOWED' });
    expect(await snapshot()).toBe(before);
  });

  it('HOUSEHOLD_FULL when the household already has two people', async () => {
    await seedH1Invite();
    const before = await snapshot();
    const res = await req('a', 'POST', '/api/household/invite', {
      body: { email: USER_D.email },
    });
    await expectJson(res, 409, { code: 'HOUSEHOLD_FULL' });
    expect(await snapshot()).toBe(before);
  });

  it('a newcomer without a household gets 403 no_household, no-store', async () => {
    const res = await req('d', 'POST', '/api/household/invite', {
      body: { email: USER_A.email },
    });
    await expectJson(res, 403, { error: 'no_household' });
  });
});

describe('AC4 revoke', () => {
  it('revokes the open invite with 204, and a second revoke writes nothing', async () => {
    await tokenFor('c');
    nowMs += 5;
    const res = await req('c', 'DELETE', '/api/household/invite');
    expect(res.status).toBe(204);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect((await invites(ids.h2))[0]?.revoked_at?.getTime()).toBe(T0 + 5);
    const before = await snapshot();
    nowMs += 5;
    const again = await req('c', 'DELETE', '/api/household/invite');
    expect(again.status).toBe(204);
    expect(again.headers.get('cache-control')).toBe('no-store');
    expect(await snapshot()).toBe(before);
  });

  it('the partner gets 403 FORBIDDEN_ROLE and nothing changes', async () => {
    await seedH1Invite();
    const before = await snapshot();
    await expectJson(await req('b', 'DELETE', '/api/household/invite'), 403, {
      code: 'FORBIDDEN_ROLE',
    });
    expect(await snapshot()).toBe(before);
  });
});

describe('AC5 GET /api/household invite', () => {
  async function inviteOf(who: Who): Promise<unknown> {
    const res = await req(who, 'GET', '/api/household');
    expect(res.status).toBe(200);
    return ((await res.json()) as { invite: unknown }).invite;
  }

  it('shows the owner exactly { email, expiresAt, status }, open then expired, null after revoke', async () => {
    expect(await inviteOf('c')).toBeNull();
    const token = await tokenFor('c');
    const expected = {
      email: 'd@example.com',
      expiresAt: new Date(T0 + INVITE_TTL_MS).toISOString(),
    };
    expect(await inviteOf('c')).toEqual({ ...expected, status: 'open' });
    nowMs = T0 + INVITE_TTL_MS - 1;
    expect(await inviteOf('c')).toEqual({ ...expected, status: 'open' });
    nowMs = T0 + INVITE_TTL_MS;
    expect(await inviteOf('c')).toEqual({ ...expected, status: 'expired' });
    const res = await req('c', 'GET', '/api/household');
    const text = await res.text();
    const [row] = await t.query<{ id: string; token_hash: string; created_by_person_id: string }>(
      'select id, token_hash, created_by_person_id from household_invite',
    );
    for (const secret of [token, row?.token_hash, row?.id]) {
      expect(text).not.toContain(secret);
    }
    expect(text).not.toContain('createdBy');
    await req('c', 'DELETE', '/api/household/invite');
    expect(await inviteOf('c')).toBeNull();
  });

  it('a partner always sees invite: null', async () => {
    await seedH1Invite();
    expect(await inviteOf('a')).toMatchObject({ status: 'open' });
    expect(await inviteOf('b')).toBeNull();
  });

  it('an accepted invite is no longer shown', async () => {
    const token = await tokenFor('c');
    expect((await accept('d', { token })).status).toBe(201);
    expect(await inviteOf('c')).toBeNull();
  });
});

describe('AC6 accept', () => {
  it('joins the inviting household as partner, without a nutrition profile', async () => {
    const token = await tokenFor('c');
    nowMs += 10;
    const res = await accept('d', { token });
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as { me: { personId: string } };
    expect(body).toEqual({
      household: { id: ids.h2, name: 'Casa 2' },
      me: { personId: expect.any(String) as string, role: 'partner' },
    });
    const [p] = await t.query<Record<string, unknown>>(
      `select household_id, role, display_name, user_id from person where id = '${body.me.personId}'`,
    );
    expect(p).toEqual({
      household_id: ids.h2,
      role: 'partner',
      display_name: 'Pessoa D',
      user_id: users.d,
    });
    const profiles = await t.query(
      `select 1 from nutrition_profile where person_id = '${body.me.personId}'`,
    );
    expect(profiles).toEqual([]);
    const [inv] = await invites(ids.h2);
    expect(inv?.accepted_at?.getTime()).toBe(T0 + 10);
    expect(inv?.accepted_by_person_id).toBe(body.me.personId);
    const me = await req('d', 'GET', '/api/household');
    expect(((await me.json()) as { household: unknown }).household).toEqual({
      id: ids.h2,
      name: 'Casa 2',
    });
  });

  it('expiry is exact: accept at expiresAt − 1 ms succeeds', async () => {
    const token = await tokenFor('c');
    nowMs = T0 + INVITE_TTL_MS - 1;
    expect((await accept('d', { token })).status).toBe(201);
  });

  it.each(['a', 'b', 'c'] as const)(
    '%s, already in a household, gets ALREADY_IN_HOUSEHOLD before the body is read',
    async (who) => {
      const token = await tokenFor('c', who === 'c' ? USER_A.email : USER_D.email);
      const before = await snapshot();
      await expectJson(await accept(who, { token }), 409, { code: 'ALREADY_IN_HOUSEHOLD' });
      await expectJson(await accept(who, undefined, '{not json'), 409, {
        code: 'ALREADY_IN_HOUSEHOLD',
      });
      expect(await snapshot()).toBe(before);
    },
  );

  it('requires a session (401, no-store)', async () => {
    const res = await api(app, 'POST', '/api/invites/accept', { body: { token: 'x' } });
    expect(res.status).toBe(401);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

/** The canonical failure, as raw parts, to compare byte for byte. */
async function parts(res: Response) {
  return {
    status: res.status, // server-timing carries a runtime duration, so it is never comparable.
    headers: [...res.headers.entries()].filter(([k]) => k !== 'server-timing'),
    body: await res.text(),
  };
}

describe('AC7 uniform failure', () => {
  interface Cause {
    /** Writes on purpose (revoke, replace, a third member…) before the failing accept. */
    setup?: (token: string) => Promise<unknown>;
    run: (token: string) => Promise<Response>;
  }
  const valid = (token: string) => accept('d', { token });
  let forB = '';
  const causes: Record<string, Cause> = {
    'missing body': { run: () => accept('d', undefined) },
    'non-JSON body': { run: () => accept('d', undefined, '{"token":') },
    'non-object body': { run: (token) => accept('d', token) },
    'non-string token': { run: () => accept('d', { token: 12 }) },
    'malformed token': { run: (token) => accept('d', { token: `${token}=` }) },
    'unknown token': { run: () => accept('d', { token: newInviteToken() }) },
    expired: {
      setup: () => {
        nowMs = T0 + INVITE_TTL_MS;
        return Promise.resolve();
      },
      run: valid,
    },
    revoked: { setup: () => req('c', 'DELETE', '/api/household/invite'), run: valid },
    replaced: { setup: () => tokenFor('c'), run: valid },
    accepted: {
      setup: async (token) => {
        expect((await valid(token)).status).toBe(201);
        // D leaves (synthetic): the invite stays accepted, and D has no person again.
        await t.query(`delete from person where user_id = '${users.d}'`);
      },
      run: valid,
    },
    'wrong session email': {
      // An open invite bound to b@example.com, presented by D.
      setup: async () => {
        forB = await tokenFor('c', USER_B.email);
      },
      run: () => accept('d', { token: forB }),
    },
    'full household': {
      setup: () =>
        t.query(
          `insert into person (household_id, role, display_name) values ('${ids.h2}', 'partner', 'X')`,
        ),
      run: valid,
    },
  };
  for (const code of ['23505', '23503', '40P01', '40001']) {
    causes[`DB error ${code}`] = {
      setup: () => {
        vi.spyOn(t.db, 'transaction').mockRejectedValueOnce(
          new Error('Failed query', { cause: Object.assign(new Error('x'), { code }) }),
        );
        return Promise.resolve();
      },
      run: valid,
    };
  }

  it.each(Object.keys(causes))('%s gives the canonical INVITE_INVALID', async (label) => {
    const canonical = await parts(await accept('d', { token: newInviteToken() }));
    expect(canonical.status).toBe(400);
    expect(JSON.parse(canonical.body)).toEqual({ code: 'INVITE_INVALID' });
    expect(new Headers(canonical.headers).get('cache-control')).toBe('no-store');
    const token = await tokenFor('c');
    const cause = causes[label];
    if (!cause) throw new Error(label);
    await cause.setup?.(token);
    const before = await snapshot();
    expect(await parts(await cause.run(token))).toEqual(canonical);
    expect(await snapshot()).toBe(before);
  });

  it('I2: any failing accept leaves the DB unchanged', async () => {
    const token = await tokenFor('c');
    await tokenFor('c', USER_B.email); // `token` is now stale (revoked)
    const canonical = await parts(await accept('d', { token: newInviteToken() }));
    const before = await snapshot();
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.constant<unknown>(undefined),
          fc.constant<unknown>({ token }),
          fc.string().map((s) => ({ token: s })),
          fc.stringMatching(/^[A-Za-z0-9_-]{43}$/).map((s) => ({ token: s })),
          fc.anything(),
        ),
        async (body) => {
          expect(await parts(await accept('d', body))).toEqual(canonical);
          expect(await snapshot()).toBe(before);
        },
      ),
      { numRuns: 100, seed: 12_017 },
    );
  }, 120_000);
});

describe('AC8 races', () => {
  it('two accepts of one token: exactly one joins', async () => {
    const token = await tokenFor('c');
    const results = await Promise.all([accept('d', { token }), accept('d', { token })]);
    const bodies = await Promise.all(results.map((r) => r.json() as Promise<{ code?: string }>));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    // The loser is the uniform failure, or ALREADY_IN_HOUSEHOLD when the winner committed before
    // its pre-check (same session user). The transaction-level race is in db/invites.test.ts.
    const loser = bodies.find((_, i) => results[i]?.status !== 201);
    expect(['INVITE_INVALID', 'ALREADY_IN_HOUSEHOLD']).toContain(loser?.code);
    expect(await memberCount(ids.h2)).toBe(2);
    expect((await invites(ids.h2))[0]?.accepted_by_person_id).not.toBeNull();
  });

  it('a create racing an accept of the old invite: full XOR invalid, never both', async () => {
    const token = await tokenFor('c');
    const [create, acc] = await Promise.all([
      createInvite('c', USER_B.email),
      accept('d', { token }),
    ]);
    const createdBody = create.body;
    const acceptBody = (await acc.json()) as { code?: string };
    const joined = acc.status === 201;
    if (joined) {
      expect(create.res.status).toBe(409);
      expect(createdBody).toEqual({ code: 'HOUSEHOLD_FULL' });
      expect(await memberCount(ids.h2)).toBe(2);
    } else {
      expect(acceptBody).toEqual({ code: 'INVITE_INVALID' });
      expect(create.res.status).toBe(201);
      expect((await invites(ids.h2))[0]?.revoked_at).not.toBeNull();
      expect(await memberCount(ids.h2)).toBe(1);
    }
  });

  it('two concurrent creates leave exactly one open invite', async () => {
    const [x, y] = await Promise.all([createInvite('c'), createInvite('c', USER_B.email)]);
    expect([x.res.status, y.res.status]).toEqual([201, 201]);
    expect(await openCount(ids.h2)).toBe(1);
  });
});

describe('AC9 create guard', () => {
  it('INVITE_PENDING while an invite for the session email is open, until revoked', async () => {
    await tokenFor('c');
    const before = await snapshot();
    await expectJson(await req('d', 'POST', '/api/household', { body: { name: 'Casa D' } }), 409, {
      code: 'INVITE_PENDING',
    });
    expect(await snapshot()).toBe(before);
    await req('c', 'DELETE', '/api/household/invite');
    expect((await req('d', 'POST', '/api/household', { body: { name: 'Casa D' } })).status).toBe(
      201,
    );
  });

  it('works again once the invite has expired', async () => {
    await tokenFor('c');
    nowMs = T0 + INVITE_TTL_MS - 1;
    expect((await req('d', 'POST', '/api/household', { body: {} })).status).toBe(409);
    nowMs = T0 + INVITE_TTL_MS;
    expect((await req('d', 'POST', '/api/household', { body: {} })).status).toBe(201);
  });

  it('ALREADY_IN_HOUSEHOLD comes first', async () => {
    await tokenFor('c', USER_A.email);
    await expectJson(await req('a', 'POST', '/api/household', { body: {} }), 409, {
      code: 'ALREADY_IN_HOUSEHOLD',
    });
  });
});

describe('AC10 logs', () => {
  it('no token, hash or email reaches the logs across every case', async () => {
    const lines: string[] = [];
    for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, m).mockImplementation((...args: unknown[]) => {
        lines.push(
          args.map((a) => (a instanceof Error ? `${a.name} ${a.message}` : String(a))).join(' '),
        );
      });
    }
    const secrets: string[] = [...ALLOWED];
    const token = await tokenFor('c');
    secrets.push(token, hashInviteToken(token));
    await createInvite('b');
    await createInvite('c', 'e@example.com');
    await createInvite('c', 'C@example.com');
    await createInvite('c', 'nope');
    await req('a', 'POST', '/api/household/invite', { body: { email: USER_D.email } });
    await req('b', 'DELETE', '/api/household/invite');
    await req('c', 'GET', '/api/household');
    await req('d', 'POST', '/api/household', { body: { name: 'Casa D' } });
    await accept('d', { token: `${token}x` });
    await accept('a', { token });
    vi.spyOn(t.db, 'transaction').mockRejectedValueOnce(
      new Error(`Failed query params: ${token} d@example.com`, { cause: { code: '40001' } }),
    );
    await accept('d', { token });
    // A DB error on create reaches onError (500): it logs the name and SQLSTATE only.
    vi.spyOn(t.db, 'transaction').mockRejectedValueOnce(
      new Error('Failed query params: d@example.com', { cause: { code: '23505' } }),
    );
    expect((await createInvite('c')).res.status).toBe(500);
    expect((await accept('d', { token })).status).toBe(201);
    await req('c', 'DELETE', '/api/household/invite');
    expect(lines.length).toBeGreaterThan(0);
    const all = lines.join('\n');
    for (const s of secrets) expect(all).not.toContain(s);
  });
});

describe('Privacy between households', () => {
  it("C cannot see, revoke or replace H1's invite", async () => {
    await seedH1Invite();
    const h1 = await snapshot({ h: ids.h1 });
    await tokenFor('c');
    await req('c', 'DELETE', '/api/household/invite');
    await tokenFor('c', USER_B.email);
    const res = await req('c', 'GET', '/api/household');
    expect(((await res.json()) as { invite: unknown }).invite).toMatchObject({
      email: 'b@example.com',
    });
    expect(await snapshot({ h: ids.h1 })).toBe(h1);
  });

  it('B (H1 partner) gets 403 on create and revoke and invite: null on read', async () => {
    await seedH1Invite();
    const before = await snapshot();
    expect((await createInvite('b')).res.status).toBe(403);
    expect((await req('b', 'DELETE', '/api/household/invite')).status).toBe(403);
    const res = await req('b', 'GET', '/api/household');
    expect(((await res.json()) as { invite: unknown }).invite).toBeNull();
    expect(await snapshot()).toBe(before);
  });

  interface Row {
    k: string;
    r: { id: string; household_id?: string; user_id?: string };
  }
  const allRows = () =>
    t.query<Row>(
      `select 'h' as k, to_jsonb(x) as r from household x
       union all select 'p', to_jsonb(x) from person x
       union all select 'n', to_jsonb(x) from nutrition_profile x
       union all select 'i', to_jsonb(x) from household_invite x`,
    );
  /** Accepts as D and returns the kinds of the rows that were added or changed. */
  async function acceptDiff(token: string): Promise<{ changed: Row[]; grew: number }> {
    const before = await allRows();
    expect((await accept('d', { token })).status).toBe(201);
    const after = await allRows();
    const key = (x: Row) => `${x.k}:${x.r.id}`;
    const old = new Map(before.map((x) => [key(x), JSON.stringify(x.r)]));
    const changed = after.filter((x) => old.get(key(x)) !== JSON.stringify(x.r));
    return { changed, grew: after.length - before.length };
  }

  it('D joins the inviting household only: one invite row and one person row change', async () => {
    const token = await tokenFor('c');
    const { changed, grew } = await acceptDiff(token);
    expect(changed.map((x) => x.k).sort()).toEqual(['i', 'p']);
    expect(grew).toBe(1);
    expect(await memberCount(ids.h1)).toBe(2);
  });

  it("D accepts H1's invite and joins H1 only: one invite row and one person row change", async () => {
    // H1 is seeded full; free B's seat so A can invite D through the API.
    await t.query(`delete from nutrition_profile where person_id = '${ids.personB}'`);
    await t.query(`delete from person where id = '${ids.personB}'`);
    const h2 = await snapshot({ h: ids.h2 });
    const token = await tokenFor('a');
    const { changed, grew } = await acceptDiff(token);
    expect(changed.map((x) => x.k).sort()).toEqual(['i', 'p']);
    expect(grew).toBe(1);
    const p = changed.find((x) => x.k === 'p');
    expect(p?.r.household_id).toBe(ids.h1);
    expect(p?.r.user_id).toBe(users.d);
    expect(changed.find((x) => x.k === 'i')?.r.household_id).toBe(ids.h1);
    expect(await memberCount(ids.h1)).toBe(2);
    expect(await memberCount(ids.h2)).toBe(1);
    expect(await snapshot({ h: ids.h2 })).toBe(h2);
  });

  it('D cannot join H1 with H1-shaped guesses, and failed accepts leave every household intact', async () => {
    await seedH1Invite(USER_B.email);
    await tokenFor('c', USER_B.email);
    const before = await snapshot();
    for (const body of [{ token: newInviteToken() }, { token: ids.h1 }, { householdId: ids.h1 }]) {
      expect((await accept('d', body)).status).toBe(400);
    }
    for (const who of ['a', 'b', 'c'] as const) {
      await accept(who, { token: newInviteToken() });
      await req(who, 'GET', '/api/household');
    }
    expect(await snapshot()).toBe(before);
  });
});
