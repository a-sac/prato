import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  NOT_ALLOWED,
  SYNTHETIC_MARKER,
  SYNTHETIC_SECRET,
  USER_A,
  USER_B,
  USER_C,
  USER_D,
  USER_E,
  USER_F,
} from '../e2e/users.ts';
import type { AppOptions } from './app.ts';
import { auth_account, auth_user, household, householdInvite, person } from './db/schema.ts';
import { migrationsFolder } from './db/test/pglite.ts';
import { createSyntheticApi } from './synthetic.ts';

const calls = vi.hoisted(() => [] as AppOptions[]);
vi.mock('./app.ts', async (importOriginal) => {
  const mod = await importOriginal<typeof import('./app.ts')>();
  return {
    ...mod,
    createApp: (opts: AppOptions) => {
      calls.push(opts);
      return mod.createApp(opts);
    },
  };
});

const ORIGIN = 'http://localhost:5173';
type App = Awaited<ReturnType<typeof createSyntheticApi>>;

let ipN = 0;
const freshIp = () => `10.9.${String(++ipN >> 8)}.${String(ipN & 255)}`;

function post(
  app: App,
  path: string,
  body: unknown,
  { origin = ORIGIN, ip = freshIp() }: { origin?: string | null; ip?: string } = {},
): Promise<Response> {
  return Promise.resolve(
    app.request(`${ORIGIN}/api${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': ip,
        ...(origin === null ? {} : { origin }),
      },
      body: JSON.stringify(body),
    }),
  );
}

const signIn = (app: App, u: { email: string; password: string }, opts?: { ip?: string }) =>
  post(app, '/auth/sign-in/email', { email: u.email, password: u.password }, opts);

function cookieOf(res: Response): { pair: string; raw: string } {
  const raw = res.headers.getSetCookie().find((c) => /^[^=]*session_token=/.test(c)) ?? '';
  return { pair: raw.split(';')[0] ?? '', raw };
}

const logged: string[] = [];
let app: App;
let opts: AppOptions;

beforeAll(async () => {
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(' '));
    });
  }
  app = await createSyntheticApi({ origin: ORIGIN, migrationsFolder });
  const last = calls.at(-1);
  if (!last) throw new Error('createApp was not called');
  opts = last;
});

afterAll(() => {
  vi.restoreAllMocks();
});

describe('createSyntheticApi (011c AC1)', () => {
  it('builds createApp with a literal synthetic AuthConfig and no test seam', () => {
    expect(opts.commit).toBe('e2e');
    expect(opts.authOptions).toBeUndefined();
    expect(opts.auth).toEqual({
      environment: 'local',
      secret: SYNTHETIC_SECRET,
      baseURL: ORIGIN,
      trustedOrigins: [ORIGIN],
      allowedEmails: [
        'a@example.com',
        'b@example.com',
        'c@example.com',
        'd@example.com',
        'e@example.com',
        'f@example.com',
      ],
    });
    expect(SYNTHETIC_SECRET.length).toBeGreaterThanOrEqual(32);
    expect(SYNTHETIC_SECRET).toContain(SYNTHETIC_MARKER);
  });

  it('registers A, B, D, E and F (default scrypt); C is left for sign-up', async () => {
    const db = opts.db;
    if (!db) throw new Error('no db');
    const users = await db.select({ email: auth_user.email, name: auth_user.name }).from(auth_user);
    const registered = [USER_A, USER_B, USER_D, USER_E, USER_F];
    expect(users.map((u) => u.email).sort()).toEqual(registered.map((u) => u.email).sort());
    expect(users.map((u) => u.name).sort()).toEqual(registered.map((u) => u.name).sort());
    const accounts = await db.select({ password: auth_account.password }).from(auth_account);
    expect(accounts).toHaveLength(registered.length);
    for (const a of accounts) {
      // Better Auth's scrypt format is `salt:key` in hex; the fast test hasher writes `test$…`.
      expect(a.password).toMatch(/^[0-9a-f]+:[0-9a-f]+$/);
    }
  });

  it('seeds A (owner) and B (partner) into one unnamed household; D, E, F have none (012c)', async () => {
    const db = opts.db;
    if (!db) throw new Error('no db');
    const homes = await db.select().from(household);
    expect(homes).toHaveLength(1);
    expect(homes[0]?.name).toBeNull();
    const people = await db
      .select({ email: auth_user.email, role: person.role, householdId: person.householdId })
      .from(person)
      .innerJoin(auth_user, eq(auth_user.id, person.userId));
    expect(people.map((p) => [p.email, p.role]).sort()).toEqual([
      [USER_A.email, 'owner'],
      [USER_B.email, 'partner'],
    ]);
    expect(people.every((p) => p.householdId === homes[0]?.id)).toBe(true);
    const invites = await db.select().from(householdInvite);
    expect(invites).toHaveLength(1);
    expect(invites[0]?.acceptedAt).not.toBeNull();
  });

  it('health reports db and auth ok', async () => {
    const res = await app.request(`${ORIGIN}/api/health`);
    expect(await res.json()).toMatchObject({ status: 'ok', db: 'ok', auth: 'ok', commit: 'e2e' });
  });

  it.each([
    'https://localhost:5173',
    'http://localhost',
    'http://example.com:5173',
    'http://localhost:5173/',
    'http://0.0.0.0:5173',
    'http://localhost.example.com:5173',
    '*',
  ])('rejects the non-loopback origin %s before creating a DB', async (origin) => {
    const before = calls.length;
    await expect(createSyntheticApi({ origin, migrationsFolder })).rejects.toThrow();
    expect(calls.length).toBe(before);
  });
});

describe('real auth, nothing relaxed (011c AC2)', () => {
  it.each([USER_A, USER_B])('$name signs in with an HttpOnly SameSite=Lax cookie', async (u) => {
    const res = await signIn(app, u);
    expect(res.status).toBe(200);
    const { pair, raw } = cookieOf(res);
    expect(pair).toMatch(/^prato\.session_token=.+/);
    expect(raw).toMatch(/;\s*HttpOnly/i);
    expect(raw).toMatch(/;\s*SameSite=Lax/i);
    const me = await app.request(`${ORIGIN}/api/me`, { headers: { cookie: pair } });
    expect(me.status).toBe(200);
    const body = JSON.stringify(await me.json());
    expect(body).toContain(u.email);
    for (const other of [USER_A, USER_B, USER_C, USER_D].filter((x) => x !== u)) {
      expect(body).not.toContain(other.email);
      expect(body).not.toContain(other.name);
    }
    const db = opts.db;
    if (!db) throw new Error('no db');
    const ids = await db.select({ id: auth_user.id, email: auth_user.email }).from(auth_user);
    const self = ids.find((r) => r.email === u.email);
    const foreign = ids.filter((r) => r.email !== u.email);
    expect(self?.id).toBeTruthy();
    expect(body).toContain(self?.id);
    expect(foreign).toHaveLength(4);
    for (const f of foreign) expect(body).not.toContain(f.id);
  });

  it('signed out, /api/me is 401', async () => {
    expect((await app.request(`${ORIGIN}/api/me`)).status).toBe(401);
  });

  it('C cannot sign in before signing up, then can sign up; a non-allowlisted email cannot', async () => {
    const c = await signIn(app, USER_C);
    expect(c.status).toBe(401);
    expect(await c.json()).toMatchObject({ code: 'INVALID_EMAIL_OR_PASSWORD' });
    const fresh = await createSyntheticApi({ origin: ORIGIN, migrationsFolder });
    expect((await post(fresh, '/auth/sign-up/email', USER_C)).status).toBe(200);
    const d = await post(fresh, '/auth/sign-up/email', { ...USER_C, email: NOT_ALLOWED.email });
    expect(d.status).toBe(400);
    expect(await d.json()).toMatchObject({ code: 'SIGN_UP_UNAVAILABLE' });
  });

  it.each([
    ['another host', 'http://127.0.0.1:5173'],
    ['another port', 'http://localhost:5174'],
    ['https', 'https://localhost:5173'],
    ['none', null],
  ])('a POST with %s as Origin is 403', async (_label, origin) => {
    const res = await post(
      app,
      '/auth/sign-in/email',
      { email: USER_A.email, password: USER_A.password },
      { origin },
    );
    expect(res.status).toBe(403);
  });

  it('the 6th wrong sign-in from one IP within 60 s is 429; another IP still gets 401', async () => {
    const ip = freshIp();
    const wrong = { email: USER_A.email, password: 'wrong-password-0000' };
    for (let i = 0; i < 5; i++) expect((await signIn(app, wrong, { ip })).status).toBe(401);
    const sixth = await signIn(app, wrong, { ip });
    expect(sixth.status).toBe(429);
    expect((await signIn(app, wrong)).status).toBe(401);
  });
});

// Loaded by URL: the SPA module imports `@/…` types the server tsconfig does not map.
interface ClientMe {
  userId: string;
  name: string;
  email: string;
  household: { id: string; name: string | null; role: string } | null;
}
const { parseMe } = (await import(new URL('../src/auth/api.ts', import.meta.url).href)) as {
  parseMe: (status: number, body: unknown) => ClientMe | null;
};

describe('client contract: real /api/me through the SPA parser (012c AC1)', () => {
  it.each([
    [USER_A, 'owner'],
    [USER_B, 'partner'],
    [USER_D, null],
  ] as const)('$email → household role %s', async (u, role) => {
    const { pair } = cookieOf(await signIn(app, u));
    const res = await app.request(`${ORIGIN}/api/me`, { headers: { cookie: pair } });
    const me = parseMe(res.status, await res.json());
    expect(me?.email).toBe(u.email);
    expect(me?.name).toBe(u.name);
    expect(me?.household?.role ?? null).toBe(role);
    if (me?.household) expect(Object.keys(me.household).sort()).toEqual(['id', 'name', 'role']);
  });
});

const { parseHousehold } = (await import(
  new URL('../src/household/api.ts', import.meta.url).href
)) as {
  parseHousehold: (body: unknown) => {
    household: { id: string; name: string | null };
    members: { displayName: string; role: string; isSelf: boolean }[];
    invite: unknown;
  };
};

describe('client contract: real GET /api/household through the SPA parser (012e AC10)', () => {
  it.each([
    [USER_A, 'owner'],
    [USER_B, 'partner'],
  ] as const)('$email: names only, never an email or user id', async (u, role) => {
    const { pair } = cookieOf(await signIn(app, u));
    const res = await app.request(`${ORIGIN}/api/household`, { headers: { cookie: pair } });
    expect(res.status).toBe(200);
    const view = parseHousehold(await res.json());
    expect(view.members.map((m) => m.displayName).sort()).toEqual([USER_A.name, USER_B.name]);
    expect(view.members.find((m) => m.isSelf)?.role).toBe(role);
    expect(view.invite).toBeNull();
    const text = JSON.stringify(view);
    for (const other of [USER_A, USER_B]) expect(text).not.toContain(other.email);
    expect(text).not.toMatch(/userId|"email"/);
  });
});

describe('privacy (011c)', () => {
  it('logs no email, name, password, cookie or IP', () => {
    const all = logged.join('\n');
    for (const u of [USER_A, USER_B, USER_C, USER_D, USER_E, USER_F]) {
      expect(all).not.toContain(u.email);
      expect(all).not.toContain(u.name);
      expect(all).not.toContain(u.password);
    }
    expect(all).not.toContain('session_token');
    expect(all).not.toMatch(/10\.9\.\d+\.\d+/);
  });
});
