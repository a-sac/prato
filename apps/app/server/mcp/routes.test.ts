import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { logFields } from './routes.ts';
import { TOOL_NAMES } from './server.ts';

describe('logFields (013b content-free logging)', () => {
  it('names the JSON-RPC method and a known tool only', () => {
    expect(logFields({ method: 'tools/list' })).toEqual({ rpc: 'tools/list', tool: null });
    expect(
      logFields({ method: 'tools/call', params: { name: 'context', arguments: { a: 1 } } }),
    ).toEqual({ rpc: 'tools/call', tool: 'context' });
    expect(logFields({ method: 'tools/call', params: { name: 'a@example.com' } })).toEqual({
      rpc: 'tools/call',
      tool: 'unknown',
    });
    expect(logFields([{ method: 'tools/list' }])).toEqual({ rpc: 'batch', tool: null });
    expect(logFields({ method: 'x'.repeat(41) })).toEqual({ rpc: 'other', tool: null });
    expect(logFields({ method: 'a b' })).toEqual({ rpc: 'other', tool: null });
    expect(logFields({ method: 'secret@example.com' })).toEqual({ rpc: 'other', tool: null });
    expect(logFields({ method: 'tools/call/extra' })).toEqual({ rpc: 'other', tool: null });
    expect(logFields({ method: 5 })).toEqual({ rpc: null, tool: null });
    expect(logFields(undefined)).toEqual({ rpc: null, tool: null });
  });

  it('property: the fields never carry anything but a short method name or a known tool', () => {
    fc.assert(
      fc.property(fc.jsonValue(), fc.string(), fc.string(), (body, method, name) => {
        for (const b of [
          body,
          { method, params: { name } },
          { method: 'tools/call', params: { name } },
        ]) {
          const { rpc, tool } = logFields(b);
          if (rpc !== null) expect(rpc).toMatch(/^[a-z][a-z/_]{0,39}$/i);
          if (tool !== null) expect([...TOOL_NAMES, 'unknown']).toContain(tool);
        }
      }),
      { numRuns: 300, seed: 13_021 },
    );
  });
});
