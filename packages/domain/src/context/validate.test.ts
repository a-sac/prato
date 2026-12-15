import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays } from '../dates';
import { validHouseholdArb, validPersonArb } from '../../test/arbitraries/context';
import { defaultHouseholdContext } from './defaults';
import {
  CONTEXT_ISSUE_CODES,
  MAX_ISSUES,
  validateHouseholdContext,
  validatePersonContext,
  type ContextIssueCode,
} from './validate';

const IDS = ['m-a', 'm-b'];
const runs = { numRuns: 200, seed: 2901 };
type Doc = Record<string, unknown>;

type Bag = Record<string, unknown>;
const walk = (d: unknown, path: string[]): Bag =>
  path.reduce<unknown>((o, k) => (o as Bag)[k], d) as Bag;
const get = (d: Doc, path: string): Bag & { push: (x: unknown) => void } =>
  walk(d, path.split('.')) as Bag & { push: (x: unknown) => void };
const set = (d: Doc, path: string, v: unknown): void => {
  const ks = path.split('.');
  walk(d, ks.slice(0, -1))[ks.at(-1) ?? ''] = v;
};
const del = (d: Doc, path: string): void => {
  const ks = path.split('.');
  // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- fixture editing by path
  delete walk(d, ks.slice(0, -1))[ks.at(-1) ?? ''];
};

function base(): Doc {
  return {
    ...defaultHouseholdContext(IDS),
    equipment: ['oven'],
    rhythm: { kind: 'batch', batchDays: [1, 3], fridgeDays: 3, useFreezer: false },
    attendance: [
      { memberId: 'm-a', date: '2028-02-29', meal: 'lunch', value: 'out' },
      { memberId: 'm-b', date: '2028-03-01', meal: 'dinner', value: 'home' },
    ],
    busy: [
      { memberId: 'm-a', date: '2028-03-01', minutes: 10 },
      { memberId: 'm-b', date: '2028-03-01', minutes: 0 },
    ],
    modes: [
      { id: 'h1', kind: 'holiday', from: '2028-03-01', to: '2028-03-10' },
      { id: 'a1', kind: 'away', from: '2028-04-01', to: '2028-04-03' },
    ],
    events: [
      {
        id: 'e1',
        label: '§Ginásio',
        anchor: '2028-03-01',
        every: 1,
        meal: 'dinner',
        members: ['m-a'],
        effect: 'out',
      },
      {
        id: 'e2',
        label: '§Reunião',
        anchor: '2028-03-02',
        every: 2,
        meal: 'lunch',
        members: ['m-b'],
        effect: 'busy',
        minutes: 15,
        until: '2030-01-01',
      },
    ],
  };
}

const many = (n: number, f: (i: number) => unknown) => Array.from({ length: n }, (_, i) => f(i));
const mutators: [string, (d: Doc) => void, ContextIssueCode, string][] = [
  [
    'version',
    (d) => {
      set(d, 'v', 2);
    },
    'badShape',
    'v',
  ],
  [
    'extra key',
    (d) => {
      set(d, 'x', 1);
    },
    'badShape',
    '',
  ],
  [
    'step',
    (d) => {
      set(d, 'cooking.3.dinner.minutes', 7);
    },
    'badStep',
    'cooking[3].dinner.minutes',
  ],
  [
    'nan',
    (d) => {
      set(d, 'cooking.3.dinner.minutes', NaN);
    },
    'notFinite',
    'cooking[3].dinner.minutes',
  ],
  [
    'infinity',
    (d) => {
      set(d, 'busy.0.minutes', -Infinity);
    },
    'notFinite',
    'busy[0].minutes',
  ],
  [
    'bounds',
    (d) => {
      set(d, 'cooking.0.lunch.minutes', 245);
    },
    'outOfBounds',
    'cooking[0].lunch.minutes',
  ],
  [
    'minutes string',
    (d) => {
      set(d, 'busy.0.minutes', '5');
    },
    'badShape',
    'busy[0].minutes',
  ],
  [
    'cook unknown',
    (d) => {
      set(d, 'cooking.3.dinner.cook', 'zz');
    },
    'unknownMember',
    'cooking[3].dinner.cook',
  ],
  [
    'cooking length',
    (d) => {
      set(d, 'cooking', (d.cooking as unknown[]).slice(1));
    },
    'badShape',
    'cooking',
  ],
  [
    'pattern extra',
    (d) => {
      set(d, 'pattern.zz', get(d, 'pattern.m-a'));
    },
    'unknownMember',
    'pattern',
  ],
  [
    'pattern missing',
    (d) => {
      del(d, 'pattern.m-b');
    },
    'badShape',
    'pattern.m-b',
  ],
  [
    'pattern dinner lunchbox',
    (d) => {
      set(d, 'pattern.m-a.1.dinner', 'lunchbox');
    },
    'lunchboxNotLunch',
    'pattern.m-a[1].dinner',
  ],
  [
    'bad date',
    (d) => {
      set(d, 'attendance.0.date', '2027-02-29');
    },
    'badDate',
    'attendance[0].date',
  ],
  [
    'dup attendance',
    (d) => {
      get(d, 'attendance').push({ ...get(d, 'attendance.0') });
    },
    'duplicateEntry',
    'attendance[2]',
  ],
  [
    'att dinner lunchbox',
    (d) => {
      set(d, 'attendance.1.value', 'lunchbox');
    },
    'lunchboxNotLunch',
    'attendance[1].value',
  ],
  [
    'att unknown member',
    (d) => {
      set(d, 'attendance.0.memberId', 'zz');
    },
    'unknownMember',
    'attendance[0].memberId',
  ],
  [
    'dup busy',
    (d) => {
      get(d, 'busy').push({ ...get(d, 'busy.0'), minutes: 5 });
    },
    'duplicateEntry',
    'busy[2]',
  ],
  [
    'private mode in household',
    (d) => {
      set(d, 'modes.0', { id: 's', kind: 'sick', from: '2028-03-01', to: '2028-03-02' });
    },
    'badShape',
    'modes[0].kind',
  ],
  [
    'range order',
    (d) => {
      set(d, 'modes.0.to', '2028-02-01');
    },
    'rangeOrder',
    'modes[0].to',
  ],
  [
    'range too long',
    (d) => {
      set(d, 'modes.0.to', '2028-05-03');
    },
    'rangeTooLong',
    'modes[0].to',
  ],
  [
    'dup mode id',
    (d) => {
      set(d, 'modes.1.id', 'h1');
    },
    'duplicateId',
    'modes[1].id',
  ],
  [
    'dup event id',
    (d) => {
      set(d, 'events.1.id', 'e1');
    },
    'duplicateId',
    'events[1].id',
  ],
  [
    'bad id',
    (d) => {
      set(d, 'events.0.id', 'a b');
    },
    'badId',
    'events[0].id',
  ],
  [
    'label untrimmed',
    (d) => {
      set(d, 'events.0.label', '§x ');
    },
    'badShape',
    'events[0].label',
  ],
  [
    'label NUL',
    (d) => {
      set(d, 'events.0.label', '§a\u0000b');
    },
    'badShape',
    'events[0].label',
  ],
  [
    'label newline',
    (d) => {
      set(d, 'events.0.label', '§a\nb');
    },
    'badShape',
    'events[0].label',
  ],
  [
    'label bidi override',
    (d) => {
      set(d, 'events.0.label', '§a\u202Eb');
    },
    'badShape',
    'events[0].label',
  ],
  [
    'label lone surrogate',
    (d) => {
      set(d, 'events.0.label', '§a\uD800b');
    },
    'badShape',
    'events[0].label',
  ],
  [
    'label blank',
    (d) => {
      set(d, 'events.0.label', '');
    },
    'blank',
    'events[0].label',
  ],
  [
    'label long',
    (d) => {
      set(d, 'events.0.label', '§'.repeat(61));
    },
    'tooLong',
    'events[0].label',
  ],
  [
    'busy without minutes',
    (d) => {
      del(d, 'events.1.minutes');
    },
    'badShape',
    'events[1].minutes',
  ],
  [
    'out with minutes',
    (d) => {
      set(d, 'events.0.minutes', 5);
    },
    'badShape',
    'events[0].minutes',
  ],
  [
    'event unknown member',
    (d) => {
      set(d, 'events.0.members', ['zz']);
    },
    'unknownMember',
    'events[0].members[0]',
  ],
  [
    'event no members',
    (d) => {
      set(d, 'events.0.members', []);
    },
    'badShape',
    'events[0].members',
  ],
  [
    'event dup members',
    (d) => {
      set(d, 'events.0.members', ['m-a', 'm-a']);
    },
    'duplicateEntry',
    'events[0].members[1]',
  ],
  [
    'event reason',
    (d) => {
      set(d, 'events.1.reason', '§doente');
    },
    'badShape',
    'events[1]',
  ],
  [
    'every',
    (d) => {
      set(d, 'events.0.every', 3);
    },
    'outOfBounds',
    'events[0].every',
  ],
  [
    'until order',
    (d) => {
      set(d, 'events.1.until', '2028-01-01');
    },
    'rangeOrder',
    'events[1].until',
  ],
  [
    'equipment unknown',
    (d) => {
      set(d, 'equipment', ['toaster']);
    },
    'unknownEquipment',
    'equipment[0]',
  ],
  [
    'equipment dup',
    (d) => {
      set(d, 'equipment', ['oven', 'oven']);
    },
    'duplicateEntry',
    'equipment[1]',
  ],
  [
    'needs freezer',
    (d) => {
      set(d, 'rhythm.useFreezer', true);
    },
    'needsFreezer',
    'rhythm.useFreezer',
  ],
  [
    'empty batch',
    (d) => {
      set(d, 'rhythm.batchDays', []);
    },
    'emptyBatchDays',
    'rhythm.batchDays',
  ],
  [
    'too many batch days',
    (d) => {
      set(d, 'rhythm.batchDays', [0, 1, 2, 3]);
    },
    'tooMany',
    'rhythm.batchDays',
  ],
  [
    'batch weekday',
    (d) => {
      set(d, 'rhythm.batchDays', [7]);
    },
    'outOfBounds',
    'rhythm.batchDays[0]',
  ],
  [
    'batch dup',
    (d) => {
      set(d, 'rhythm.batchDays', [2, 2]);
    },
    'duplicateEntry',
    'rhythm.batchDays[1]',
  ],
  [
    'fridge',
    (d) => {
      set(d, 'rhythm.fridgeDays', 5);
    },
    'outOfBounds',
    'rhythm.fridgeDays',
  ],
  [
    '401 overrides',
    (d) => {
      set(
        d,
        'attendance',
        many(401, (i) => ({
          memberId: 'm-a',
          date: addDays('2027-01-01', Math.floor(i / 2)),
          meal: i % 2 ? 'dinner' : 'lunch',
          value: 'out',
        })),
      );
    },
    'tooMany',
    'attendance',
  ],
  [
    '201 busy',
    (d) => {
      set(
        d,
        'busy',
        many(201, (i) => ({
          memberId: 'm-a',
          date: addDays('2027-01-01', i),
          minutes: 5,
        })),
      );
    },
    'tooMany',
    'busy',
  ],
  [
    '31 events',
    (d) => {
      set(
        d,
        'events',
        many(31, (i) => ({
          id: `e${String(i)}`,
          label: '§x',
          anchor: '2028-03-01',
          every: 1,
          meal: 'lunch',
          members: ['m-a'],
          effect: 'out',
        })),
      );
    },
    'tooMany',
    'events',
  ],
  [
    '21 modes',
    (d) => {
      set(
        d,
        'modes',
        many(21, (i) => ({
          id: `h${String(i)}`,
          kind: 'away',
          from: '2028-03-01',
          to: '2028-03-02',
        })),
      );
    },
    'tooMany',
    'modes',
  ],
];

describe('validateHouseholdContext', () => {
  it('accepts the base fixture and long-lived events', () => {
    expect(validateHouseholdContext(base(), IDS)).toEqual({ ok: true, errors: [] });
  });
  it('exports the 20 codes', () => {
    expect([...CONTEXT_ISSUE_CODES]).toEqual([
      'badDate',
      'outOfBounds',
      'badStep',
      'notFinite',
      'badShape',
      'unknownMember',
      'unknownEquipment',
      'duplicateId',
      'duplicateEntry',
      'rangeOrder',
      'rangeTooLong',
      'lunchboxNotLunch',
      'emptyBatchDays',
      'needsFreezer',
      'tooMany',
      'blank',
      'tooLong',
      'badId',
      'badBudget',
      'unknownStore',
    ]);
  });
  it.each(mutators)('V2 %s', (_n, mutate, code, path) => {
    const d = base();
    mutate(d);
    const r = validateHouseholdContext(d, IDS);
    expect(r.errors.map((e) => [e.code, e.path])).toEqual([[code, path]]);
    expect(r.ok).toBe(false);
  });
  it('params carry numbers only', () => {
    const d = base();
    set(d, 'cooking.0.lunch.minutes', 245);
    set(d, 'cooking.1.lunch.minutes', 7);
    expect(validateHouseholdContext(d, IDS).errors).toEqual([
      { code: 'outOfBounds', path: 'cooking[0].lunch.minutes', params: { min: 0, max: 240 } },
      { code: 'badStep', path: 'cooking[1].lunch.minutes', params: { step: 5 } },
    ]);
  });
  it('no oracle: foreign and random member ids give identical issues', () => {
    const a = base();
    const b = base();
    set(a, 'events.0.members', ['foreign-household-member']);
    set(b, 'events.0.members', ['zzzz']);
    set(a, 'pattern.foreign-household-member', get(a, 'pattern.m-a'));
    set(b, 'pattern.zzzz', get(b, 'pattern.m-a'));
    expect(validateHouseholdContext(a, IDS)).toEqual(validateHouseholdContext(b, IDS));
  });
  it('V1 valid arbitraries validate', () => {
    fc.assert(
      fc.property(validHouseholdArb(IDS, { nearCaps: true }), (d) => {
        expect(validateHouseholdContext(d, IDS).errors).toEqual([]);
      }),
      runs,
    );
    fc.assert(
      fc.property(validHouseholdArb(['m-a']), (d) => {
        expect(validateHouseholdContext(d, ['m-a']).ok).toBe(true);
      }),
      runs,
    );
  });
  it('V3 never throws, deterministic', () => {
    fc.assert(
      fc.property(fc.anything(), fc.anything(), (doc, ids) => {
        const m = Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [];
        const a = validateHouseholdContext(doc, m);
        expect(validateHouseholdContext(doc, m)).toEqual(a);
        expect(a.ok).toBe(a.errors.length === 0);
        validatePersonContext(doc);
      }),
      runs,
    );
    expect(
      validateHouseholdContext(JSON.parse('{"__proto__":1,"pattern":{"__proto__":1}}'), IDS).ok,
    ).toBe(false);
  });
  it('P5 issues never carry label text', () => {
    for (const label of ['§ ', '§'.repeat(70), '   ']) {
      const d = base();
      set(d, 'events.0.label', label);
      expect(JSON.stringify(validateHouseholdContext(d, IDS))).not.toContain('§');
    }
  });
});

describe('validatePersonContext', () => {
  const ok = () => ({
    v: 1,
    modes: [
      { id: 's1', kind: 'sick', from: '2028-03-01', to: '2028-03-05' },
      { id: 'f1', kind: 'freeMeal', date: '2028-03-02', meal: 'lunch' },
    ],
  });
  it('accepts valid and V1 arbitrary', () => {
    expect(validatePersonContext(ok()).ok).toBe(true);
    fc.assert(
      fc.property(validPersonArb, (d) => {
        expect(validatePersonContext(d).errors).toEqual([]);
      }),
      runs,
    );
  });
  const cases: [string, (d: Doc) => void, ContextIssueCode, string][] = [
    [
      'holiday',
      (d) => {
        set(d, 'modes.0', { id: 'h', kind: 'holiday', from: '2028-03-01', to: '2028-03-02' });
      },
      'badShape',
      'modes[0].kind',
    ],
    [
      'order',
      (d) => {
        set(d, 'modes.0.to', '2028-02-01');
      },
      'rangeOrder',
      'modes[0].to',
    ],
    [
      'long',
      (d) => {
        set(d, 'modes.0.to', '2028-06-01');
      },
      'rangeTooLong',
      'modes[0].to',
    ],
    [
      'dup id',
      (d) => {
        set(d, 'modes.1.id', 's1');
      },
      'duplicateId',
      'modes[1].id',
    ],
    [
      'dup free',
      (d) => {
        get(d, 'modes').push({ id: 'f2', kind: 'freeMeal', date: '2028-03-02', meal: 'lunch' });
      },
      'duplicateEntry',
      'modes[2]',
    ],
    [
      'bad meal',
      (d) => {
        set(d, 'modes.1.meal', 'brunch');
      },
      'badShape',
      'modes[1].meal',
    ],
    [
      'too many',
      (d) => {
        set(
          d,
          'modes',
          many(61, (i) => ({
            id: `f${String(i)}`,
            kind: 'freeMeal',
            date: addDays('2028-01-01', i),
            meal: 'lunch',
          })),
        );
      },
      'tooMany',
      'modes',
    ],
    [
      'no kind',
      (d) => {
        set(d, 'modes.0', { id: 'x' });
      },
      'badShape',
      'modes[0].kind',
    ],
    [
      'version',
      (d) => {
        set(d, 'v', 0);
      },
      'badShape',
      'v',
    ],
  ];
  it.each(cases)('%s', (_n, mutate, code, path) => {
    const d = ok();
    mutate(d);
    expect(validatePersonContext(d).errors.map((e) => [e.code, e.path])).toEqual([[code, path]]);
  });
  it('rejects non-objects', () => {
    expect(validatePersonContext(null).errors).toEqual([{ code: 'badShape', path: '' }]);
    expect(validateHouseholdContext([], IDS).ok).toBe(false);
  });
});

describe('label filter and issue bounds', () => {
  const unsafe = fc.oneof(
    fc.integer({ min: 0, max: 0x1f }),
    fc.integer({ min: 0x7f, max: 0x9f }),
    fc.constantFrom(0x2028, 0x2029, 0x061c, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x2060, 0xfeff),
    fc.integer({ min: 0x202a, max: 0x202e }),
    fc.integer({ min: 0x2066, max: 0x2069 }),
    fc.integer({ min: 0xe0000, max: 0xe007f }),
  );
  const labelIssues = (label: string) => {
    const d = defaultHouseholdContext(IDS) as unknown as Doc;
    (d.events as unknown[]).push({
      id: 'e1',
      label,
      anchor: '2026-01-05',
      every: 1,
      meal: 'dinner',
      members: ['m-a'],
      effect: 'out',
    });
    return validateHouseholdContext(d, IDS);
  };

  it('rejects labels containing invisible or line-breaking characters', () => {
    fc.assert(
      fc.property(unsafe, fc.constantFrom('a', 'ç', 'Ginásio'), (cp, w) => {
        for (const label of [
          `§${w}${String.fromCodePoint(cp)}${w}`,
          `§${w}${String.fromCodePoint(cp)}`,
        ]) {
          const r = labelIssues(label);
          expect(r.ok).toBe(false);
          expect(JSON.stringify(r.errors)).not.toContain('§');
        }
      }),
      runs,
    );
  });

  it('accepts pt-PT words with accents and emoji', () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom('ação', 'Pão', 'çúbico', 'à', 'Ginásio', '🍽️', '🙂'), {
          minLength: 1,
          maxLength: 5,
        }),
        (ws) => {
          expect(labelIssues(`§${ws.join(' ')}`).ok).toBe(true);
        },
      ),
      runs,
    );
  });

  it('bounds the issue count for arbitrarily large inputs', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 3000 }), (n) => {
        const d = defaultHouseholdContext(IDS) as unknown as Doc;
        d.events = Array.from({ length: n }, () => 1);
        d.attendance = Array.from({ length: n }, () => 1);
        d.equipment = Array.from({ length: n }, () => 1);
        const extra = Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${String(i)}`, 1]));
        const r = validateHouseholdContext({ ...d, ...extra }, IDS);
        expect(r.errors.length).toBeLessThanOrEqual(MAX_ISSUES);
        expect(r.ok).toBe(false);
      }),
      { numRuns: 30, seed: 2902 },
    );
  });
});
