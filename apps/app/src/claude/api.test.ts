import { describe, expect, it, vi } from 'vitest';
import {
  ClaudeLoadError,
  ClaudeParseError,
  connectorUrl,
  createClaudeApi,
  parseConnections,
} from './api';

describe('parseConnections', () => {
  it('keeps only id, client, since and drops clientHost/clientName', () => {
    const rows = parseConnections({
      connections: [
        {
          id: 'a',
          client: 'unverified',
          clientName: 'Claude',
          clientHost: 'claude.ai',
          since: 's',
        },
      ],
    });
    expect(rows).toEqual([{ id: 'a', client: 'unverified', since: 's' }]);
  });

  it('maps an unknown client to unverified and keeps known ones', () => {
    const rows = parseConnections({
      connections: [
        { id: 'a', client: 'claude', since: 's' },
        { id: 'b', client: 'claudeLocal', since: 's' },
        { id: 'c', client: 'whatever', since: 's' },
      ],
    });
    expect(rows.map((r) => r.client)).toEqual(['claude', 'claudeLocal', 'unverified']);
  });

  it.each([
    null,
    [],
    {},
    { connections: 'x' },
    { connections: [null] },
    { connections: [{ id: 1, client: 'claude', since: 's' }] },
    { connections: [{ id: 'a', since: 's' }] },
  ])('throws on malformed body %j', (body) => {
    expect(() => parseConnections(body)).toThrow(ClaudeParseError);
  });
});

describe('connectorUrl', () => {
  it.each([
    ['https://prato.example', 'https://prato.example/mcp'],
    ['https://prato.example/', 'https://prato.example/mcp'],
    ['http://localhost:5173', 'http://localhost:5173/mcp'],
  ])('%s', (origin, expected) => {
    expect(connectorUrl(origin)).toBe(expected);
  });
});

describe('createClaudeApi', () => {
  it('list: throws ClaudeLoadError with the status, and on network failure', async () => {
    const a = createClaudeApi(() => Promise.resolve(new Response('x', { status: 401 })));
    await expect(a.list()).rejects.toMatchObject({ status: 401 });
    const b = createClaudeApi(() => Promise.reject(new Error('down')));
    await expect(b.list()).rejects.toBeInstanceOf(ClaudeLoadError);
  });

  it('list: a non-JSON 200 body fails closed', async () => {
    const a = createClaudeApi(() => Promise.resolve(new Response('nope', { status: 200 })));
    await expect(a.list()).rejects.toBeInstanceOf(ClaudeParseError);
  });

  it('revoke: paths, 204, errors and network', async () => {
    const f = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
    const api = createClaudeApi(f);
    expect(await api.revoke('c 1')).toEqual({ ok: true });
    expect(f).toHaveBeenLastCalledWith(
      '/api/me/claude/c%201',
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(await api.revoke()).toEqual({ ok: true });
    expect(f).toHaveBeenLastCalledWith(
      '/api/me/claude',
      expect.objectContaining({ method: 'DELETE' }),
    );
    const e = createClaudeApi(() =>
      Promise.resolve(new Response(JSON.stringify({ code: 'X' }), { status: 404 })),
    );
    expect(await e.revoke('a')).toEqual({ ok: false, error: { status: 404, code: 'X' } });
    const n = createClaudeApi(() => Promise.reject(new Error('down')));
    expect(await n.revoke('a')).toEqual({ ok: false, error: 'network' });
  });
});
