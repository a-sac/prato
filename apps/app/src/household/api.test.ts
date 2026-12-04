import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { HouseholdParseError, createHouseholdApi, parseHousehold } from './api.ts';

const TOKEN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMN_-0';

const json = (status: number, b: unknown) =>
  new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

function api(res: () => Promise<Response>) {
  const fetchImpl = vi.fn<FetchFn>(res);
  return { fetchImpl, household: createHouseholdApi(fetchImpl) };
}

describe('HouseholdApi.create (012c AC3)', () => {
  it('POSTs same-origin JSON { name } to /api/household; 201 is ok and the body is not kept', async () => {
    const { fetchImpl, household } = api(() =>
      Promise.resolve(json(201, { household: { id: 'h1', name: 'Casa' }, me: { personId: 'p' } })),
    );
    expect(await household.create('Casa')).toEqual({ ok: true });
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe('/api/household');
    expect(init?.method).toBe('POST');
    expect(init?.credentials).toBe('same-origin');
    expect(new Headers(init?.headers).get('content-type')).toBe('application/json');
    expect(JSON.parse(init?.body as string)).toEqual({ name: 'Casa' });
  });

  it('errors are { status, code } only (code kept only when it is a string)', async () => {
    const cases: [Response, unknown][] = [
      [
        json(409, { code: 'INVITE_PENDING', message: 'x' }),
        { status: 409, code: 'INVITE_PENDING' },
      ],
      [json(400, { code: 1 }), { status: 400, code: undefined }],
      [new Response('<html>', { status: 502 }), { status: 502, code: undefined }],
    ];
    for (const [res, error] of cases) {
      const { household } = api(() => Promise.resolve(res));
      expect(await household.create('')).toEqual({ ok: false, error });
    }
  });

  it('a rejected fetch is network', async () => {
    const { household } = api(() => Promise.reject(new TypeError('Failed to fetch')));
    expect(await household.create('')).toEqual({ ok: false, error: 'network' });
  });
});

describe('HouseholdApi.acceptInvite (012c AC7)', () => {
  it('sends the token only in the JSON body of POST /api/invites/accept', async () => {
    const { fetchImpl, household } = api(() => Promise.resolve(json(201, {})));
    expect(await household.acceptInvite(TOKEN)).toEqual({ ok: true });
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe('/api/invites/accept');
    expect(url).not.toContain(TOKEN);
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ token: TOKEN });
    expect(JSON.stringify(init?.headers)).not.toContain(TOKEN);
  });

  it('maps 400 / 409 / network', async () => {
    let r = api(() => Promise.resolve(json(400, { code: 'INVITE_INVALID' })));
    expect(await r.household.acceptInvite(TOKEN)).toEqual({
      ok: false,
      error: { status: 400, code: 'INVITE_INVALID' },
    });
    r = api(() => Promise.resolve(json(409, { code: 'ALREADY_IN_HOUSEHOLD' })));
    expect(await r.household.acceptInvite(TOKEN)).toEqual({
      ok: false,
      error: { status: 409, code: 'ALREADY_IN_HOUSEHOLD' },
    });
    r = api(() => Promise.reject(new TypeError('offline')));
    expect(await r.household.acceptInvite(TOKEN)).toEqual({ ok: false, error: 'network' });
  });
});

// ---- 012e: GET /api/household, invites, rename ----

const SHARING = {
  personalMeals: true,
  portions: true,
  plan: false,
  goals: false,
  logs: false,
  supplements: false,
  training: false,
  measurements: 'off',
} as const;

const VIEW = {
  household: { id: 'h1', name: 'Casa Teste' },
  members: [{ id: 'p-a', displayName: 'Pessoa A', role: 'owner', isSelf: true, sharing: SHARING }],
  invite: { email: 'e@example.com', expiresAt: '2026-12-06T10:00:00.000Z', status: 'open' },
};

describe('parseHousehold (012e AC10, strict)', () => {
  it('keeps exactly household{id,name}, members[{id,displayName,role,isSelf,sharing}], invite', () => {
    expect(parseHousehold(VIEW)).toEqual(VIEW);
    expect(parseHousehold({ ...VIEW, invite: null }).invite).toBeNull();
    expect(parseHousehold({ ...VIEW, household: { id: 'h1', name: null } }).household.name).toBe(
      null,
    );
  });

  it('drops email, userId and unknown keys at every level', () => {
    const noisy = {
      ...VIEW,
      extra: 1,
      household: { ...VIEW.household, ownerEmail: 'a@example.com' },
      members: [
        {
          ...VIEW.members[0],
          email: 'a@example.com',
          userId: 'u-a',
          token: 'x',
          sharing: { ...SHARING, extra: true },
        },
      ],
      invite: { ...VIEW.invite, token: 'secret', url: 'https://x/#t' },
    };
    const out = parseHousehold(noisy);
    expect(out).toEqual(VIEW);
    expect(JSON.stringify(out)).not.toMatch(/userId|token|url|ownerEmail|a@example\.com/);
  });

  it.each([
    ['not an object', 'x'],
    ['no household', { ...VIEW, household: null }],
    ['unknown role', { ...VIEW, members: [{ ...VIEW.members[0], role: 'admin' }] }],
    ['members not an array', { ...VIEW, members: {} }],
    ['isSelf not boolean', { ...VIEW, members: [{ ...VIEW.members[0], isSelf: 'yes' }] }],
    [
      'bad measurement level',
      { ...VIEW, members: [{ ...VIEW.members[0], sharing: { ...SHARING, measurements: 'all' } }] },
    ],
    [
      'missing sharing key',
      { ...VIEW, members: [{ ...VIEW.members[0], sharing: { personalMeals: true } }] },
    ],
    ['bad invite status', { ...VIEW, invite: { ...VIEW.invite, status: 'accepted' } }],
    ['invite without email', { ...VIEW, invite: { ...VIEW.invite, email: 1 } }],
    ['name not a string', { ...VIEW, household: { id: 'h1', name: 3 } }],
  ])('throws HouseholdParseError on %s (fail closed)', (_, body) => {
    expect(() => parseHousehold(body)).toThrow(HouseholdParseError);
  });

  it('T2: never throws anything but HouseholdParseError and output keys are exact', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.jsonValue(),
          fc.record({
            household: fc.jsonValue(),
            members: fc.array(fc.jsonValue()),
            invite: fc.jsonValue(),
            email: fc.string(),
            userId: fc.string(),
            token: fc.string(),
          }),
        ),
        (body) => {
          let out;
          try {
            out = parseHousehold(body);
          } catch (e) {
            expect(e).toBeInstanceOf(HouseholdParseError);
            return;
          }
          expect(Object.keys(out).sort()).toEqual(['household', 'invite', 'members']);
          expect(Object.keys(out.household).sort()).toEqual(['id', 'name']);
          for (const m of out.members) {
            expect(Object.keys(m).sort()).toEqual([
              'displayName',
              'id',
              'isSelf',
              'role',
              'sharing',
            ]);
          }
          if (out.invite) {
            expect(Object.keys(out.invite).sort()).toEqual(['email', 'expiresAt', 'status']);
          }
        },
      ),
      { numRuns: 300, seed: 12_005 },
    );
  });
});

describe('HouseholdApi.get (012e AC9)', () => {
  it('GETs /api/household same-origin and returns the parsed view', async () => {
    const { fetchImpl, household } = api(() =>
      Promise.resolve(json(200, { ...VIEW, members: [{ ...VIEW.members[0], email: 'x' }] })),
    );
    expect(await household.get()).toEqual(VIEW);
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe('/api/household');
    expect(init?.method ?? 'GET').toBe('GET');
    expect(init?.credentials).toBe('same-origin');
  });

  it('throws on a network failure, a non-200 or a malformed body', async () => {
    for (const res of [
      () => Promise.reject(new TypeError('offline')),
      () => Promise.resolve(json(500, {})),
      () => Promise.resolve(json(401, {})),
      () => Promise.resolve(new Response('<html>', { status: 200 })),
      () => Promise.resolve(json(200, { household: null })),
    ]) {
      const { household } = api(res);
      await expect(household.get()).rejects.toThrow();
    }
  });
});

describe('HouseholdApi.createInvite / revokeInvite / rename (012e AC11, AC13, AC15)', () => {
  it('createInvite POSTs { email } and returns only url and expiresAt', async () => {
    const { fetchImpl, household } = api(() =>
      Promise.resolve(
        json(201, {
          url: `https://prato.example/convite#${TOKEN}`,
          expiresAt: VIEW.invite.expiresAt,
          x: 1,
        }),
      ),
    );
    expect(await household.createInvite('e@example.com')).toEqual({
      ok: true,
      url: `https://prato.example/convite#${TOKEN}`,
      expiresAt: VIEW.invite.expiresAt,
    });
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe('/api/household/invite');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ email: 'e@example.com' });
  });

  it('createInvite: a 201 without a usable url or expiry is a failure, never a link', async () => {
    for (const body of [
      {},
      { url: 1, expiresAt: 'x' },
      { url: 'javascript:alert(1)', expiresAt: VIEW.invite.expiresAt },
    ]) {
      const { household } = api(() => Promise.resolve(json(201, body)));
      expect((await household.createInvite('e@example.com')).ok).toBe(false);
    }
  });

  it('createInvite errors are { status, code } only', async () => {
    const { household } = api(() =>
      Promise.resolve(json(400, { code: 'INVITE_EMAIL_SELF', message: 'x' })),
    );
    expect(await household.createInvite('a@example.com')).toEqual({
      ok: false,
      error: { status: 400, code: 'INVITE_EMAIL_SELF' },
    });
  });

  it('revokeInvite DELETEs /api/household/invite; 204 is ok', async () => {
    const { fetchImpl, household } = api(() =>
      Promise.resolve(new Response(null, { status: 204 })),
    );
    expect(await household.revokeInvite()).toEqual({ ok: true });
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe('/api/household/invite');
    expect(init?.method).toBe('DELETE');
    expect(init?.body).toBeUndefined();
  });

  it('rename PATCHes { name } (null for blank) and returns the parsed household', async () => {
    const { fetchImpl, household } = api(() =>
      Promise.resolve(json(200, { household: { id: 'h1', name: 'Nova', extra: 1 } })),
    );
    expect(await household.rename('Nova')).toEqual({
      ok: true,
      household: { id: 'h1', name: 'Nova' },
    });
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe('/api/household');
    expect(init?.method).toBe('PATCH');
    expect(JSON.parse(init?.body as string)).toEqual({ name: 'Nova' });
    await household.rename(null);
    expect(JSON.parse(fetchImpl.mock.calls[1]?.[1]?.body as string)).toEqual({ name: null });
  });

  it('rename maps INVALID_HOUSEHOLD_NAME and a malformed 200', async () => {
    let r = api(() => Promise.resolve(json(400, { code: 'INVALID_HOUSEHOLD_NAME' })));
    expect(await r.household.rename('x')).toEqual({
      ok: false,
      error: { status: 400, code: 'INVALID_HOUSEHOLD_NAME' },
    });
    r = api(() => Promise.resolve(json(200, { household: { id: 1 } })));
    expect((await r.household.rename('x')).ok).toBe(false);
  });
});

describe('HouseholdApi.setSharing (012f AC18, P3)', () => {
  const SHARING = {
    personalMeals: true,
    portions: true,
    plan: true,
    goals: false,
    logs: false,
    supplements: false,
    training: false,
    measurements: 'off',
  };

  it('PATCHes /api/me/sharing with only the changed key (no person id) and returns the parsed sharing', async () => {
    const { fetchImpl, household } = api(() =>
      Promise.resolve(json(200, { sharing: { ...SHARING, personId: 'p-x', email: 'x@y' } })),
    );
    expect(await household.setSharing({ plan: true })).toEqual({ ok: true, sharing: SHARING });
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe('/api/me/sharing');
    expect(init?.method).toBe('PATCH');
    expect(init?.credentials).toBe('same-origin');
    expect(JSON.parse(init?.body as string)).toEqual({ plan: true });
  });

  it('errors are { status, code } only; a malformed 200 is a failure; a rejected fetch is network', async () => {
    const cases: [() => Promise<Response>, unknown][] = [
      [
        () => Promise.resolve(json(400, { code: 'INVALID_SHARING' })),
        { ok: false, error: { status: 400, code: 'INVALID_SHARING' } },
      ],
      [
        () => Promise.resolve(json(200, { sharing: { ...SHARING, measurements: 'some' } })),
        { ok: false, error: { status: 200, code: undefined } },
      ],
      [
        () => Promise.resolve(json(200, {})),
        { ok: false, error: { status: 200, code: undefined } },
      ],
      [() => Promise.reject(new TypeError('Failed to fetch')), { ok: false, error: 'network' }],
    ];
    for (const [res, out] of cases) {
      const { household } = api(res);
      expect(await household.setSharing({ measurements: 'trend' })).toEqual(out);
    }
  });
});
