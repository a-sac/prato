import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import * as api from '../index';
import { addDays } from '../dates';
import { itemsArb, logsArb, TODAY, validSpecArb } from '../../test/arbitraries/supplements';
import { SUPPLEMENT_BOUNDS } from './bounds';
import { supplementDigest } from './digest';
import { logDecision, matchByName } from './log';
import { dueOn, inPlan, isActiveOn, isPrescribed, todayList } from './schedule';
import type { Supplement, SupplementLog, SupplementSpec } from './types';
import { supplementKey, validateSupplementSet, validateSupplementSpec } from './validate';

const cfg = { numRuns: 200, seed: 25 };
const MARK = '§';

function deepFreeze<T>(v: T): T {
  if (typeof v === 'object' && v !== null && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Reflect.ownKeys(v)) deepFreeze((v as Record<PropertyKey, unknown>)[k]);
  }
  return v;
}

const base: SupplementSpec = {
  name: 'Suplemento A',
  timing: { at: 'anytime' },
  frequency: { kind: 'daily' },
};
const sup = (
  id: string,
  over: Partial<SupplementSpec> = {},
  rest: Partial<Supplement> = {},
): Supplement => ({
  id,
  spec: { ...base, name: `Suplemento ${id}`, ...over },
  source: 'self',
  stoppedOn: null,
  ...rest,
});
const codes = (x: unknown): string[] => {
  const r = validateSupplementSpec(x);
  return r.ok ? [] : (r.issues ?? []).map((i) => `${i.code}@${i.path}`);
};

describe('validateSupplementSpec (AC1-3)', () => {
  it('S1: valid arbitraries validate', () => {
    fc.assert(
      fc.property(validSpecArb, (s) => validateSupplementSpec(s).ok),
      cfg,
    );
  });

  const faults: [string, (s: Record<string, unknown>) => unknown, string][] = [
    ['unknownKey@', (s) => ({ ...s, extra: 1 }), 'unknownKey@'],
    ['badShape@name', (s) => ({ ...s, name: 3 }), 'badShape@name'],
    ['badText@name', (s) => ({ ...s, name: 'a\nb' }), 'badText@name'],
    ['blank@name', (s) => ({ ...s, name: '' }), 'blank@name'],
    ['tooLong@name', (s) => ({ ...s, name: 'x'.repeat(61) }), 'tooLong@name'],
    ['tooLong@notes', (s) => ({ ...s, notes: 'x'.repeat(201) }), 'tooLong@notes'],
    ['badShape@dose', (s) => ({ ...s, dose: 'x' }), 'badShape@dose'],
    ['unknownKey@dose', (s) => ({ ...s, dose: { amount: 1, unit: 'g', x: 1 } }), 'unknownKey@dose'],
    [
      'unknownValue unit',
      (s) => ({ ...s, dose: { amount: 1, unit: 'kg' } }),
      'unknownValue@dose.unit',
    ],
    ['badShape unit', (s) => ({ ...s, dose: { amount: 1, unit: 1 } }), 'badShape@dose.unit'],
    [
      'badShape amount',
      (s) => ({ ...s, dose: { amount: '1', unit: 'g' } }),
      'badShape@dose.amount',
    ],
    [
      'notFinite',
      (s) => ({ ...s, dose: { amount: Infinity, unit: 'g' } }),
      'notFinite@dose.amount',
    ],
    ['zero', (s) => ({ ...s, dose: { amount: 0, unit: 'g' } }), 'outOfBounds@dose.amount'],
    ['over max', (s) => ({ ...s, dose: { amount: 100.01, unit: 'g' } }), 'outOfBounds@dose.amount'],
    ['badStep', (s) => ({ ...s, dose: { amount: 0.3, unit: 'capsule' } }), 'badStep@dose.amount'],
    ['badShape timing', (s) => ({ ...s, timing: null }), 'badShape@timing'],
    ['unknownKey timing', (s) => ({ ...s, timing: { at: 'anytime', x: 1 } }), 'unknownKey@timing'],
    ['badShape at', (s) => ({ ...s, timing: { at: 1 } }), 'badShape@timing.at'],
    ['unknownValue at', (s) => ({ ...s, timing: { at: 'noon' } }), 'unknownValue@timing.at'],
    ['withMeal no slot', (s) => ({ ...s, timing: { at: 'withMeal' } }), 'inconsistent@timing.slot'],
    [
      'withMeal bad slot',
      (s) => ({ ...s, timing: { at: 'withMeal', slot: 'preWorkout' } }),
      'inconsistent@timing.slot',
    ],
    [
      'withMeal unknown slot',
      (s) => ({ ...s, timing: { at: 'withMeal', slot: 'x' } }),
      'inconsistent@timing.slot',
    ],
    [
      'withMeal slot type',
      (s) => ({ ...s, timing: { at: 'withMeal', slot: 1 } }),
      'badShape@timing.slot',
    ],
    [
      'slot without withMeal',
      (s) => ({ ...s, timing: { at: 'bedtime', slot: 'lunch' } }),
      'inconsistent@timing.slot',
    ],
    ['badShape freq', (s) => ({ ...s, frequency: [] }), 'badShape@frequency'],
    ['badShape kind', (s) => ({ ...s, frequency: { kind: 1 } }), 'badShape@frequency.kind'],
    [
      'unknown kind',
      (s) => ({ ...s, frequency: { kind: 'weekly' } }),
      'unknownValue@frequency.kind',
    ],
    [
      'days on daily',
      (s) => ({ ...s, frequency: { kind: 'daily', days: [1] } }),
      'unknownKey@frequency',
    ],
    ['days missing', (s) => ({ ...s, frequency: { kind: 'weekdays' } }), 'badShape@frequency.days'],
    [
      'days non-int',
      (s) => ({ ...s, frequency: { kind: 'weekdays', days: [1.5] } }),
      'badShape@frequency.days',
    ],
    [
      'day 7',
      (s) => ({ ...s, frequency: { kind: 'weekdays', days: [7] } }),
      'outOfBounds@frequency.days',
    ],
    [
      'no days',
      (s) => ({ ...s, frequency: { kind: 'weekdays', days: [] } }),
      'inconsistent@frequency.days',
    ],
    [
      'all 7 days',
      (s) => ({ ...s, frequency: { kind: 'weekdays', days: [0, 1, 2, 3, 4, 5, 6] } }),
      'inconsistent@frequency.days',
    ],
    [
      'dup days',
      (s) => ({ ...s, frequency: { kind: 'weekdays', days: [1, 1] } }),
      'inconsistent@frequency.days',
    ],
    [
      'unordered days',
      (s) => ({ ...s, frequency: { kind: 'weekdays', days: [3, 1] } }),
      'inconsistent@frequency.days',
    ],
  ];
  it.each(faults)('single fault %s', (_n, edit, expected) => {
    expect(codes(edit({ ...base }))).toEqual([expected]);
  });

  it('S1: single-fault injection on random valid specs', () => {
    fc.assert(
      fc.property(validSpecArb, (s) => {
        expect(codes({ ...s, extra: 1 })).toEqual(['unknownKey@']);
        expect(codes({ ...s, name: '' })).toEqual(['blank@name']);
      }),
      cfg,
    );
  });

  it('every unit: max and step edges', () => {
    for (const [unit, b] of Object.entries(SUPPLEMENT_BOUNDS.dose)) {
      expect(codes({ ...base, dose: { amount: b.max, unit } })).toEqual([]);
      expect(codes({ ...base, dose: { amount: b.step, unit } })).toEqual([]);
      expect(codes({ ...base, dose: { amount: b.max + b.step, unit } })).toEqual([
        'outOfBounds@dose.amount',
      ]);
    }
    expect(codes({ ...base, dose: { amount: 0.1 + 0.2 - 0.2, unit: 'ml' } })).toEqual([]);
    expect(codes({ ...base, dose: { amount: 0.35, unit: 'ml' } })).toEqual(['badStep@dose.amount']);
  });

  it('weekdays [0..5] is valid, 60 char name is valid, whitespace name is blank', () => {
    expect(codes({ ...base, frequency: { kind: 'weekdays', days: [0, 1, 2, 3, 4, 5] } })).toEqual(
      [],
    );
    expect(codes({ ...base, name: 'x'.repeat(60) })).toEqual([]);
    expect(codes({ ...base, name: '  ' })).toEqual(['blank@name']);
  });

  it('S2: total on any JSON', () => {
    fc.assert(
      fc.property(fc.jsonValue(), (j) => {
        expect(() => validateSupplementSpec(deepFreeze(j))).not.toThrow();
        expect(validateSupplementSpec(j)).toEqual(validateSupplementSpec(j));
      }),
      cfg,
    );
    expect(codes(null)).toEqual(['badShape@']);
  });

  it('S7: the marker never appears in issues', () => {
    fc.assert(
      fc.property(fc.constantFrom('name', 'notes', 'unit', 'at', 'slot', 'kind'), (k) => {
        const x = {
          name: k === 'name' ? `${MARK}\n` : 'a',
          notes: k === 'notes' ? `${MARK}\n` : 'a',
          dose: { amount: 1, unit: k === 'unit' ? MARK : 'g', [MARK]: 1 },
          timing: { at: k === 'at' ? MARK : 'withMeal', slot: k === 'slot' ? MARK : 'lunch' },
          frequency: { kind: k === 'kind' ? MARK : 'daily', [MARK]: 1 },
          [MARK]: 1,
        };
        expect(JSON.stringify(validateSupplementSpec(x))).not.toContain(MARK);
      }),
      cfg,
    );
  });
});

describe('validateSupplementSet (AC4)', () => {
  it('caps and duplicates', () => {
    const many = Array.from({ length: 31 }, (_, i) => sup(`n${String(i)}`));
    expect(validateSupplementSet(many)).toMatchObject({
      ok: false,
      issues: [{ code: 'tooMany', params: { max: 30 } }],
    });
    expect(validateSupplementSet(many.slice(0, 30)).ok).toBe(true);
    const stopped = Array.from({ length: 201 }, (_, i) =>
      sup(`n${String(i)}`, {}, { stoppedOn: '2027-01-01' }),
    );
    expect(validateSupplementSet(stopped)).toMatchObject({
      issues: [{ code: 'tooMany', params: { max: 200 } }],
    });
    const dup = [
      sup('a', { name: 'Vitamina D' }),
      sup('b', { name: 'vitamina  d' }),
      sup('c', { name: 'Vitamína D' }),
    ];
    expect(validateSupplementSet(dup)).toMatchObject({
      issues: [
        { code: 'duplicateName', path: '[1]' },
        { code: 'duplicateName', path: '[2]' },
      ],
    });
    const ok = [
      sup('a', { name: 'Vitamina D' }),
      sup('b', { name: 'vitamina d' }, { stoppedOn: '2027-01-01' }),
    ];
    expect(validateSupplementSet(ok).ok).toBe(true);
  });

  it('S6: key idempotent, collisions flagged', () => {
    fc.assert(
      fc.property(fc.string(), (s) => {
        expect(supplementKey(supplementKey(s))).toBe(supplementKey(s));
      }),
      cfg,
    );
    fc.assert(
      fc.property(validSpecArb, (s) => {
        const r = validateSupplementSet([
          sup('a', s),
          sup('b', { ...s, name: ` ${s.name.toUpperCase()} ` }),
        ]);
        if (supplementKey(s.name) !== '') expect(r.ok).toBe(false);
      }),
      cfg,
    );
  });
});

describe('source and due (AC5-6)', () => {
  it('source helpers and stopped boundary', () => {
    expect(isPrescribed(sup('a'))).toBe(false);
    expect(isPrescribed(sup('a', {}, { source: 'otherProfessional' }))).toBe(true);
    expect(inPlan(sup('a', {}, { source: 'otherProfessional' }))).toBe(false);
    expect(inPlan(sup('a', {}, { source: 'dietitian' }))).toBe(true);
    const s = sup('a', {}, { stoppedOn: '2027-06-10' });
    expect(isActiveOn(s, '2027-06-09')).toBe(true);
    expect(isActiveOn(s, '2027-06-10')).toBe(false);
    expect(dueOn(s, '2027-06-10', null)).toBe('notDue');
  });

  it('dueOn by frequency', () => {
    // 2027-06-14 is a Monday (0)
    const w = sup('a', { frequency: { kind: 'weekdays', days: [0, 2] } });
    expect(dueOn(w, '2027-06-14', null)).toBe('due');
    expect(dueOn(w, '2027-06-15', null)).toBe('notDue');
    expect(dueOn(sup('a'), TODAY, null)).toBe('due');
    expect(dueOn(sup('a', { frequency: { kind: 'asNeeded' } }), TODAY, 'rest')).toBe('asNeeded');
    const t = sup('a', { frequency: { kind: 'trainingDays' } });
    const r = sup('a', { frequency: { kind: 'restDays' } });
    expect([dueOn(t, TODAY, null), dueOn(r, TODAY, null)]).toEqual(['conditional', 'conditional']);
    expect([dueOn(t, TODAY, 'training'), dueOn(t, TODAY, 'rest')]).toEqual(['due', 'notDue']);
    expect([dueOn(r, TODAY, 'training'), dueOn(r, TODAY, 'rest')]).toEqual(['notDue', 'due']);
  });

  it('S5: partition with a day type', () => {
    fc.assert(
      fc.property(itemsArb, fc.constantFrom('training', 'rest', null), (items, dt) => {
        for (const s of items) {
          const d = dueOn(s, TODAY, dt);
          const k = s.spec.frequency.kind;
          const cond =
            dt === null && (k === 'trainingDays' || k === 'restDays') && isActiveOn(s, TODAY);
          expect(d === 'conditional').toBe(cond);
        }
      }),
      cfg,
    );
  });
});

describe('todayList (AC7)', () => {
  it('orders by timing, slot, key then id', () => {
    const items = [
      sup('z', { timing: { at: 'anytime' } }),
      sup('y', { timing: { at: 'bedtime' } }),
      sup('x', { timing: { at: 'withMeal', slot: 'dinner' } }),
      sup('w', { timing: { at: 'withMeal', slot: 'breakfast' } }),
      sup('v', { timing: { at: 'wakeUp' } }),
      sup('u', { timing: { at: 'postWorkout' } }),
      sup('t', { timing: { at: 'preWorkout' } }),
      sup('s', { name: 'Suplemento v', timing: { at: 'wakeUp' } }),
    ];
    expect(todayList(items, [], TODAY, null).map((e) => e.id)).toEqual([
      's',
      'v',
      'w',
      'x',
      't',
      'u',
      'y',
      'z',
    ]);
  });

  it('shows logged off-day and stopped items; hides unlogged ones', () => {
    const off = sup('a', { frequency: { kind: 'restDays' } });
    const stopped = sup('b', {}, { stoppedOn: '2027-06-01' });
    const hidden = sup('c', {}, { stoppedOn: '2027-06-01' });
    const logs: SupplementLog[] = [
      { supplementId: 'a', date: TODAY, status: 'taken' },
      { supplementId: 'b', date: TODAY, status: 'skipped' },
      { supplementId: 'c', date: '2027-06-14', status: 'taken' },
    ];
    const list = todayList([off, stopped, hidden], logs, TODAY, 'training');
    expect(list.map((e) => [e.id, e.group, e.status])).toEqual([
      ['a', 'asNeeded', 'taken'],
      ['b', 'asNeeded', 'skipped'],
    ]);
  });

  it('S2/S3: total, deterministic, no mutation, shuffle-stable, covers due items once', () => {
    fc.assert(
      fc.property(
        itemsArb.chain((items) =>
          fc.tuple(
            fc.constant(items),
            logsArb(items),
            fc.shuffledSubarray(items, { minLength: items.length }),
          ),
        ),
        fc.constantFrom('training', 'rest', null),
        ([items, logs, shuffled], dt) => {
          deepFreeze(items);
          deepFreeze(logs);
          const a = todayList(items, logs, TODAY, dt);
          expect(todayList(shuffled, logs, TODAY, dt)).toEqual(a);
          const ids = a.map((e) => e.id);
          expect(new Set(ids).size).toBe(ids.length);
          const logged = new Set(logs.filter((l) => l.date === TODAY).map((l) => l.supplementId));
          for (const s of items) {
            const due = dueOn(s, TODAY, dt);
            expect(ids.includes(s.id)).toBe(due !== 'notDue' || logged.has(s.id));
          }
        },
      ),
      cfg,
    );
  });
});

describe('logDecision (AC8)', () => {
  const items = [sup('a'), sup('s', {}, { stoppedOn: '2027-06-12' })];
  const dec = (op: object | null): unknown => logDecision(items, op as never, TODAY);
  it('upsert and clear', () => {
    expect(dec({ supplementId: 'a', date: TODAY, status: 'taken' })).toEqual({
      ok: true,
      value: { kind: 'upsert', supplementId: 'a', date: TODAY, status: 'taken' },
    });
    expect(dec({ supplementId: 'a', date: TODAY, status: null })).toEqual({
      ok: true,
      value: { kind: 'clear', supplementId: 'a', date: TODAY },
    });
  });
  it('rejections and window edges', () => {
    const code = (op: object | null): string | undefined => {
      const r = dec(op) as { ok: boolean; issues?: { code: string }[] };
      return r.ok ? undefined : r.issues?.[0]?.code;
    };
    expect(code({ supplementId: 'q', date: TODAY, status: 'taken' })).toBe('unknownSupplement');
    expect(code({ supplementId: 'a', date: '2027-02-30', status: 'taken' })).toBe('badDate');
    expect(code({ supplementId: 'a', date: addDays(TODAY, 1), status: 'taken' })).toBe(
      'futureDate',
    );
    expect(code({ supplementId: 'a', date: addDays(TODAY, -7), status: 'taken' })).toBeUndefined();
    expect(code({ supplementId: 'a', date: addDays(TODAY, -8), status: 'taken' })).toBe('tooOld');
    expect(code({ supplementId: 's', date: '2027-06-12', status: 'taken' })).toBe('stopped');
    expect(code({ supplementId: 's', date: '2027-06-11', status: 'taken' })).toBeUndefined();
    expect(code({ supplementId: 'a', date: TODAY, status: 'missed' })).toBe('badShape');
    expect(code(null)).toBe('badShape');
  });
  it('S4: apply then todayList shows the status; idempotent', () => {
    const apply = (
      logs: SupplementLog[],
      d: { kind: string; supplementId: string; date: string; status?: string },
    ): SupplementLog[] => {
      const rest = logs.filter((l) => !(l.supplementId === d.supplementId && l.date === d.date));
      return d.kind === 'upsert' ? [...rest, d as SupplementLog] : rest;
    };
    fc.assert(
      fc.property(
        fc.constantFrom('taken', 'skipped', null),
        fc.constantFrom('taken', 'skipped', null),
        (s1, s2) => {
          const d1 = logDecision(items, { supplementId: 'a', date: TODAY, status: s1 }, TODAY);
          const d2 = logDecision(items, { supplementId: 'a', date: TODAY, status: s2 }, TODAY);
          if (!d1.ok || !d2.ok) throw new Error('expected ok');
          const once = apply(apply([], d1.value), d2.value);
          expect(apply(once, d2.value)).toEqual(once);
          expect(todayList(items, once, TODAY, null).find((e) => e.id === 'a')?.status).toBe(s2);
        },
      ),
      cfg,
    );
  });
});

describe('matchByName (AC9)', () => {
  it('matches the single active item', () => {
    const items = [
      sup('a', { name: 'Vitamina D' }),
      sup('b', { name: 'Ómega 3' }, { stoppedOn: '2027-01-01' }),
    ];
    expect(matchByName(items, 'vitamina  d')?.id).toBe('a');
    expect(matchByName(items, 'omega 3')).toBeNull();
    expect(matchByName(items, '!!!')).toBeNull();
    expect(matchByName([sup('a', { name: 'X' }), sup('b', { name: 'x' })], 'x')).toBeNull();
  });
});

describe('supplementDigest (AC10)', () => {
  it('null without active items; counts the due group', () => {
    expect(supplementDigest([], [], TODAY, null)).toBeNull();
    expect(
      supplementDigest([sup('a', {}, { stoppedOn: '2027-01-01' })], [], TODAY, null),
    ).toBeNull();
    const items = [
      sup(
        'a',
        { timing: { at: 'withMeal', slot: 'lunch' }, dose: { amount: 1, unit: 'tablet' } },
        { source: 'dietitian' },
      ),
      sup('b'),
      sup('c'),
      sup('d', { frequency: { kind: 'asNeeded' } }),
    ];
    const logs: SupplementLog[] = [
      { supplementId: 'a', date: TODAY, status: 'taken' },
      { supplementId: 'b', date: TODAY, status: 'skipped' },
      { supplementId: 'd', date: TODAY, status: 'taken' },
    ];
    expect(supplementDigest(items, logs, TODAY, null)).toEqual({ due: 3, taken: 1, skipped: 1 });
    const full = supplementDigest(items, logs, TODAY, null, 'full');
    expect(full?.entries?.[0]).toEqual({
      name: 'Suplemento a',
      dose: { amount: 1, unit: 'tablet' },
      at: 'withMeal',
      slot: 'lunch',
      status: 'taken',
      prescribed: true,
    });
    expect(full?.entries).toHaveLength(4);
  });
});

describe('safety', () => {
  it('exports no recommendation, score or streak', () => {
    const banned = /recommend|suggest|advice|score|streak|adherence|missed|judge/i;
    const supplementNames = Object.keys(api).filter((n) =>
      /supplement|dose|timing|due|today|logDecision|matchByName|inPlan|isPrescribed|isActiveOn/i.test(
        n,
      ),
    );
    expect(supplementNames.length).toBeGreaterThan(5);
    expect(supplementNames.filter((n) => banned.test(n))).toEqual([]);
    const items = [sup('a')];
    const keys = [
      ...Object.keys(todayList(items, [], TODAY, null)[0] ?? {}),
      ...Object.keys(supplementDigest(items, [], TODAY, null, 'full') ?? {}),
    ];
    expect(keys.filter((k) => banned.test(k))).toEqual([]);
  });
});

describe('activeSupplementNames (log tool known list)', () => {
  const emitted = (s: string): number =>
    Array.from(s).reduce((n, ch) => {
      if (ch === '<' || ch === '>') return n + 6;
      if (ch === '"' || ch === '\\') return n + 2;
      const cp = ch.codePointAt(0) ?? 0;
      return n + (cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4);
    }, 0);
  const nameArb = fc.oneof(
    fc.string({ minLength: 1, maxLength: 60 }),
    fc.string({ minLength: 1, maxLength: 60, unit: 'grapheme' }),
    fc.string({
      minLength: 1,
      maxLength: 60,
      unit: fc.constantFrom('<', '>', '"', '𠮷', '😀', 'á'),
    }),
  );
  const listArb = fc
    .array(fc.tuple(nameArb, fc.boolean()), { maxLength: 40 })
    .map((xs) =>
      xs.map(([name, stopped], i) =>
        sup(String(i), { name }, { stoppedOn: stopped ? addDays(TODAY, -1) : null }),
      ),
    );

  it('caps each name, keeps name-key order, counts the rest in more and only lists active items', () => {
    fc.assert(
      fc.property(listArb, (items) => {
        const active = items.filter((s) => isActiveOn(s, TODAY));
        const { known, more } = api.activeSupplementNames(items, TODAY);
        expect(known.length + more).toBe(active.length);
        for (const n of known) {
          expect(Array.from(n).length).toBeLessThanOrEqual(60);
          expect(emitted(n)).toBeLessThanOrEqual(90);
        }
        const all = active
          .map((s) => ({ k: supplementKey(s.spec.name), n: api.digestName(s.spec.name, 'json') }))
          .sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))
          .map((x) => x.n);
        expect(known).toEqual(all.slice(0, known.length));
        // Pessimistic bound on the emitted list: ≤ 4 quarter-token units per emitted byte.
        expect(JSON.stringify(known).length).toBeLessThanOrEqual(api.MAX_KNOWN_NAMES_COST * 2);
      }),
      cfg,
    );
  });

  it('30 Latin names of 60 characters always fit; the json form keeps tag characters raw', () => {
    const items = Array.from({ length: 30 }, (_, i) =>
      sup(String(i), { name: `${'a'.repeat(58)}${String(i).padStart(2, '0')}` }),
    );
    expect(api.activeSupplementNames(items, TODAY).more).toBe(0);
    expect(api.digestName('<b>', 'json')).toBe('<b>');
    expect(api.digestName('<b>')).toBe('&lt;b&gt;');
    expect(api.digestName('<>'.repeat(30), 'json')).toBe('<>'.repeat(7) + '<');
  });
});
