import { describe, expect, it, vi } from 'vitest';
import { createSupplementsApi, parseItem, parseToday, SupplementsLoadError } from './api';

const item = {
  id: 'x',
  name: 'Suplemento A',
  timing: { at: 'wakeUp' },
  frequency: { kind: 'daily' },
  source: 'self',
  prescribed: false,
  stoppedOn: null,
};
const res = (status: number, body?: unknown) =>
  Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status }));

describe('supplements adapter (025g)', () => {
  it('parses a valid item and rejects one the domain would reject', () => {
    expect(parseItem(item).spec.name).toBe('Suplemento A');
    expect(() => parseItem({ ...item, name: '' })).toThrow(SupplementsLoadError);
    expect(() => parseItem({ ...item, source: 'nope' })).toThrow(SupplementsLoadError);
    expect(() => parseItem({ ...item, dose: { amount: 0, unit: 'mg' } })).toThrow(
      SupplementsLoadError,
    );
  });

  it('parses review ids, dropping unknown ones, and tolerates a missing field (025i1)', () => {
    expect(parseItem(item).review).toEqual({ categories: [], conflicts: [] });
    const r = parseItem({
      ...item,
      review: {
        categories: ['iron', 'newCategory', 7],
        conflicts: [
          { sensitivity: 'fish', level: 'allergy' },
          { sensitivity: 'unknown', level: 'allergy' },
          { sensitivity: 'milk', level: 'weird' },
        ],
      },
    }).review;
    expect(r).toEqual({
      categories: ['iron'],
      conflicts: [{ sensitivity: 'fish', level: 'allergy' }],
    });
    expect(parseItem({ ...item, review: 'x' }).review).toEqual({ categories: [], conflicts: [] });
  });

  it('parses today entries with a null dose', () => {
    const v = parseToday({
      date: '2026-12-02',
      entries: [
        {
          id: 'x',
          name: 'A',
          dose: null,
          timing: { at: 'bedtime' },
          source: 'self',
          group: 'due',
          status: null,
        },
      ],
    });
    expect(v.entries[0]).toMatchObject({ dose: null, status: null, group: 'due' });
    expect(() => parseToday({ date: 'd', entries: [{ id: 1 }] })).toThrow(SupplementsLoadError);
  });

  it('sends no person id and clears a log with DELETE', async () => {
    const f = vi.fn(() => res(204));
    const api = createSupplementsApi(f);
    await api.setLog('i d', '2026-12-02', null);
    expect(f).toHaveBeenCalledWith(
      '/api/me/supplements/i%20d/log/2026-12-02',
      expect.objectContaining({ method: 'DELETE' }),
    );
    await api.setLog('x', '2026-12-02', 'taken');
    expect(f).toHaveBeenLastCalledWith(
      '/api/me/supplements/x/log/2026-12-02',
      expect.objectContaining({ method: 'PUT', body: '{"status":"taken"}' }),
    );
  });

  it('keeps only codes and paths from a 400, and maps network errors', async () => {
    const api = createSupplementsApi(() =>
      res(400, {
        code: 'SUPPLEMENT_INVALID',
        issues: [{ code: 'blank', path: 'name', text: 'x' }],
      }),
    );
    const r = await api.create(
      { name: 'a', timing: { at: 'anytime' }, frequency: { kind: 'daily' } },
      'self',
    );
    expect(r).toEqual({
      ok: false,
      error: { status: 400 },
      issues: [{ code: 'blank', path: 'name' }],
    });
    const off = createSupplementsApi(() => Promise.reject(new Error('x')));
    expect(await off.remove('x')).toMatchObject({ ok: false, error: 'network' });
    await expect(off.list()).rejects.toBeInstanceOf(SupplementsLoadError);
  });

  it('treats a 2xx save with an unreadable body as saved, not failed', async () => {
    const spec = {
      name: 'a',
      timing: { at: 'anytime' as const },
      frequency: { kind: 'daily' as const },
    };
    for (const body of [{ item: { id: 1 } }, 'nope', null]) {
      const api = createSupplementsApi(() => res(201, body));
      expect(await api.create(spec, 'self')).toEqual({ ok: true, item: null });
      expect(await api.update('x', spec, 'self', null)).toEqual({ ok: true, item: null });
    }
    const bad = createSupplementsApi(() => res(500, {}));
    expect(await bad.create(spec, 'self')).toMatchObject({ ok: false });
  });
});
