import { describe, expect, it, vi } from 'vitest';
import { createHouseholdApi } from './api.ts';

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
