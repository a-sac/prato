import { describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';

describe('createApp', () => {
  it('GET /api/health returns status, domain check and commit', async () => {
    const res = await createApp({ commit: 'abc1234' }).request('/api/health');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ status: 'ok', domain: 'ok', commit: 'abc1234' });
  });

  it('unknown /api paths return a JSON 404', async () => {
    const res = await createApp({ commit: 'x' }).request('/api/nope');
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toEqual({ error: 'not_found' });
  });

  it('thrown errors return a generic JSON 500 with no leak', async () => {
    const app = createApp({ commit: 'x' });
    app.get('/boom', () => {
      throw new Error('secret detail');
    });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await app.request('/api/boom');
    expect(spy).toHaveBeenCalledOnce();
    spy.mockRestore();
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: 'internal' });
    expect(text).not.toContain('secret');
    expect(text).not.toContain('at ');
  });
});
