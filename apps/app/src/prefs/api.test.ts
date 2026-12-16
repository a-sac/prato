import { defaultFoodPrefs } from '@prato/domain';
import { describe, expect, it } from 'vitest';
import { PrefsParseError, createPrefsApi, parsePrefsGet } from './api';
import { prefsWriteFailure } from './errors';

const ok = { prefs: defaultFoodPrefs(), rev: 0, planSlots: false };

describe('parsePrefsGet', () => {
  it('keeps exactly prefs, rev and planSlots', () => {
    expect(parsePrefsGet({ ...ok, extra: 'x' })).toEqual(ok);
  });

  it.each([
    ['not an object', null],
    ['null prefs', { ...ok, prefs: null }],
    ['invalid prefs', { ...ok, prefs: { ...defaultFoodPrefs(), avoidTags: ['nope'] } }],
    ['negative rev', { ...ok, rev: -1 }],
    ['missing planSlots', { prefs: ok.prefs, rev: 0 }],
  ])('rejects %s', (_, body) => {
    expect(() => parsePrefsGet(body)).toThrow(PrefsParseError);
  });
});

describe('createPrefsApi', () => {
  it('maps a 400 to its code and a thrown fetch to network', async () => {
    const bad = createPrefsApi(() =>
      Promise.resolve(new Response(JSON.stringify({ code: 'PREFS_INVALID' }), { status: 400 })),
    );
    expect(await bad.ops([{ op: 'setAvoidTag', tag: 'raw', avoid: true }])).toEqual({
      ok: false,
      error: { status: 400, code: 'PREFS_INVALID' },
    });
    const down = createPrefsApi(() => Promise.reject(new Error('offline')));
    expect(await down.ops([{ op: 'setAvoidTag', tag: 'raw', avoid: true }])).toEqual({
      ok: false,
      error: 'network',
    });
  });
});

describe('prefsWriteFailure', () => {
  it('never shows a raw code; lost or 5xx outcomes are unconfirmed warnings', () => {
    expect(prefsWriteFailure('network').tone).toBe('warning');
    expect(prefsWriteFailure({ status: 503, code: undefined }).key).toBe(
      'screens.prefs.status.unconfirmed',
    );
    expect(prefsWriteFailure({ status: 409, code: 'PREFS_CONFLICT' }).key).toBe(
      'screens.prefs.status.conflict',
    );
    expect(prefsWriteFailure({ status: 400, code: 'PREFS_INVALID' })).toEqual({
      tone: 'danger',
      key: 'screens.prefs.status.failed',
    });
  });
});
