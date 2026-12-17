import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { days, eater, input, PLAN, plannerInputArb, recipe } from '../../test/arbitraries/planner';
import { RECIPE_PROTEINS } from '../recipes/types';
import { checkWeek } from './check';
import { generateWeek } from './generate';
import type { PlannerInput } from './types';

/** 32-bit FNV-1a, twice with different offsets: a compact fingerprint of a JSON output. */
function fingerprint(s: string): string {
  const fnv = (offset: number) => {
    let h = offset;
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
  };
  return `${fnv(0x811c9dc5)}${fnv(0x01234567)}`;
}

/** Synthetic weeks with lunch boxes, busy and no-time cells under every rhythm. */
function handBuilt(): PlannerInput[] {
  const kinds = ['everyMeal', 'cookOnceEatTwice', 'everyFewDays', 'batch'] as const;
  const out: PlannerInput[] = [];
  for (let k = 0; k < 12; k += 1) {
    out.push(
      input({
        seed: 1000 + k,
        household: {
          equipment: ['oven', 'microwave'],
          rhythm: {
            kind: kinds[k % kinds.length] ?? 'everyMeal',
            batchDays: [2, 6],
            fridgeDays: 1 + (k % 4),
            useFreezer: k % 3 === 0,
          },
        },
        recipes: Array.from({ length: 16 }, (_, i) =>
          recipe(`r-${String(i).padStart(3, '0')}`, {
            known: i < 13,
            protein: RECIPE_PROTEINS[(i + k) % RECIPE_PROTEINS.length] ?? 'none',
            totalMinutes: 5 + ((i * 7) % 40),
            tags: i % 2 === 0 ? ['packable', 'freezes'] : i % 3 === 0 ? ['packable'] : ['soup'],
          }),
        ),
        eaters: [eater('m-a', { rules: k % 2 === 0 ? PLAN : null }), eater('m-b')],
        days: days(['m-a', 'm-b'], (i) => ({
          lunch: {
            diners: (i + k) % 3 === 0 ? ['m-a'] : ['m-a', 'm-b'],
            lunchboxes: (i + k) % 3 === 0 ? ['m-b'] : [],
            minutes: (i + k) % 4 === 1 ? 15 : 45,
          },
          dinner: { minutes: (i + k) % 5 === 3 ? 0 : 60 },
        })),
      }),
    );
  }
  return out;
}

const cases = (): PlannerInput[] => [
  ...handBuilt(),
  ...fc.sample(plannerInputArb, { seed: 9032, numRuns: 48 }),
];

const declining = (inp: PlannerInput): PlannerInput => ({
  ...inp,
  eaters: inp.eaters.map((e) => ({ ...e, acceptsLeftovers: false })),
});

/**
 * Fingerprints of 030a's output for `cases()` (recorded before 032a). Re-recorded once for 028e
 * (ADR-110 amendment): variety is judged per eater-set and each unit draws its jitter from its own
 * stream, so these are 030a's rules under that change; every case still passes `checkWeek` below.
 * 028e2 (known share and `maxNew` per eater-set, relaxed per member) moved none of them; its review
 * fix (a shared cell's `why` judged on cells all its eaters eat) moved only `why` codes, never a pick.
 * Re-recorded for 028e2's safety review: units cooked for a shared cell are placed before any
 * single-eater unit (shared tier first), which moves picks; every case still passes `checkWeek`.
 */
const GOLDEN: readonly string[] = [
  'c28f41d2f2db43d4',
  '8c40bb5f929fc339',
  '7b801246a46f9780',
  '12f8c18531a90aa7',
  '2581e7f8a96182de',
  'd49b9ad0a2e5966a',
  '14b52af771c590ed',
  '190a5fd76af5cedd',
  'ff785060269629c6',
  '738a130eb748e96c',
  'b53d89f32afc1259',
  '2d4706db6165a671',
  '36f9cfc8242a6d9a',
  '09f1e7226705177c',
  'f7d5e8c79a2d4de9',
  '1987f52ebb2baa18',
  'd2a8745958096b27',
  'df2ecade5885cf90',
  '0cd5c46b7b584b0d',
  '7ed80a2da54e85fb',
  'acf758b9d24f025b',
  '29cdb0d865693ace',
  'c1b2bc01df183d53',
  '989f5654e5f950be',
  'd7036f987f2871e6',
  'ae94e88db5e2813b',
  '1793ccc3f00864a1',
  '50df0cab4daebe0d',
  'e3f0d7e2f46f94f0',
  '2663d585fc8b9c4f',
  'fb39962b26b83591',
  '317f10d2b12d7c44',
  'ed09291fae4c649d',
  '5b77bb2beb13a6c5',
  '3cd9ac89c95117ab',
  'e27c9474f9aa0c7a',
  'a620e74b3ff44c2d',
  'c1d55e831819637d',
  '46cdba4474451f9a',
  '30b7bdbddf4940a3',
  '4910a7368e3fb33c',
  '3047610b23d8fe0d',
  'b182a7e452285532',
  '6f1f32fa4dbae4c8',
  '4f120ae2c12eb968',
  'afd411ebdbf87155',
  '2b2393971617e845',
  'c9f9ec5453955212',
  '4413de54bc9b10f2',
  'f32dedd2bb143680',
  '4664e9d33b1b7725',
  '64982acd12f6ee3b',
  '90328e23f0f7a26d',
  'b5268a4b82886881',
  '4dc1d263d62a563d',
  '2b1ecef655cc547c',
  'ad404ea035601506',
  '56de572379ea8aad',
  'e2bc2aa1f4dae1df',
  'ec0afbb30fec3205',
];

/**
 * The output without each member's own `relaxed` codes (028e2, ADR-110), a field added after the
 * fingerprints were recorded: everything else (picks, reasons, household codes) must not move.
 */
function withoutPersonalRelaxed(r: ReturnType<typeof generateWeek>): unknown {
  if (!r.ok) return r;
  const personal = Object.fromEntries(
    Object.entries(r.value.personal).map(([id, p]) => [
      id,
      { servings: p.servings, ruleShort: p.ruleShort, meals: p.meals },
    ]),
  );
  return { ...r, value: { ...r.value, personal } };
}

describe('generateWeek golden (032a AC3)', () => {
  it('with nobody accepting leftovers the output is byte-identical to 030a', () => {
    expect(cases().filter((i) => generateWeek(i).ok).length).toBeGreaterThan(40);
    const got = cases().map((inp) =>
      fingerprint(JSON.stringify(withoutPersonalRelaxed(generateWeek(declining(inp))))),
    );
    expect(got).toEqual(GOLDEN);
    for (const inp of cases().map(declining)) {
      const r = generateWeek(inp);
      if (r.ok) expect(checkWeek(r.value, inp)).toEqual({ shared: [], personal: {} });
    }
  });
});
