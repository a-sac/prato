import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { authorizeRequest, parseRpcBody, toolReply } from './mcp.ts';

describe('parseRpcBody', () => {
  it('reads a plain JSON-RPC body', () => {
    expect(parseRpcBody('{"jsonrpc":"2.0","id":1,"result":{"ok":true}}')).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: { ok: true },
    });
  });

  it('reads the message of a Streamable HTTP event stream', () => {
    const sse = 'event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"a":1}}\n\n';
    expect(parseRpcBody(sse)).toEqual({ jsonrpc: '2.0', id: 2, result: { a: 1 } });
  });

  it('throws on a body that is neither', () => {
    expect(() => parseRpcBody('<html>')).toThrow();
  });
});

describe('toolReply', () => {
  it('returns the text block parsed, and keeps the raw text', () => {
    const r = toolReply({
      jsonrpc: '2.0',
      id: 1,
      result: { content: [{ type: 'text', text: '{"v":1}' }] },
    });
    expect(r).toEqual({ isError: false, text: '{"v":1}', json: { v: 1 } });
  });

  it('flags isError and tolerates non-JSON text', () => {
    const r = toolReply({
      jsonrpc: '2.0',
      id: 1,
      result: { isError: true, content: [{ type: 'text', text: 'Input validation error' }] },
    });
    expect(r).toEqual({ isError: true, text: 'Input validation error', json: null });
  });

  it('throws on a JSON-RPC error: the gate or the protocol, not a tool outcome', () => {
    expect(() =>
      toolReply({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'no' } }),
    ).toThrow(/-32000/);
  });
});

describe('authorizeRequest', () => {
  it('builds an S256 PKCE authorize path bound to the MCP resource', () => {
    const { path, verifier } = authorizeRequest('cid', { resource: 'http://127.0.0.1:4173/mcp' });
    const url = new URL(path, 'http://x');
    expect(url.pathname).toBe('/api/auth/oauth2/authorize');
    expect(url.searchParams.get('client_id')).toBe('cid');
    expect(url.searchParams.get('resource')).toBe('http://127.0.0.1:4173/mcp');
    expect(url.searchParams.get('scope')).toBe('prato offline_access');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toBe(
      createHash('sha256').update(verifier).digest('base64url'),
    );
  });
});
