import {
  addDays,
  ESTIMATE_FLAGS,
  fromDraftInput,
  type LoggedWeek,
  type Observation,
  PLAN_FIT_KINDS,
  PLAN_REVIEW_MAX_WEEKS,
  type PlanFitDigest,
  type PlanFitStatus,
  planFitSummary,
  type PlanReviewPending,
  SENSITIVITIES,
  SLOT_ORDER,
  type DraftMacroTargets,
  loadWeekDoc,
  type PlanDraftInput,
} from '@prato/domain';
import { api } from '../../http/test/api.ts';
import { scopedDb } from '../../db/scoped.ts';
import { createTestDb } from '../../db/test/pglite.ts';
import { seedActivePlan } from '../../db/test/plan-rules.ts';
import { scopeForPerson } from '../../db/test/scope.ts';
import { saveDraftFor } from '../../plan-rules/store.ts';
import { createSupplement } from '../../supplements/store.ts';
import { connectMcp, seedMcpWorld, textOf, type McpWorld } from '../test/mcp-client.ts';
import { addItem, mkProduct, mkStore, setPrice, type Who } from '../test/prices-seed.ts';
import { MAX_TOOL_ISSUES } from '../tools/plan-rules.ts';
import { MAX_BATCH } from '../tools/recipes.ts';
import type { BriefSample, ToolDefinition } from './tokens.ts';

/**
 * Live sources (spec 013b): the real `/mcp` route through the SDK v2 in-memory client with a token
 * from the scripted OAuth flow, on synthetic fixtures at their maximum sizes (60-character names,
 * an 80-character household). Never hand-copy definitions here.
 */
const NAME = 'Maria Joana Albuquerque Figueiredo de Vasconcelos e Sampaios';
const OTHER = 'João Pedro Magalhães Cavaleiro de Bettencourt e Albuquerques';
const HOUSEHOLD =
  'Casa da Quinta das Laranjeiras de Cima, Rua do Pinheiro Manso, Vila Nova de Gaia';
for (const [s, n] of [
  [NAME, 60],
  [OTHER, 60],
  [HOUSEHOLD, 80],
] as const) {
  if (Array.from(s).length !== n) throw new Error('fixture size');
}

/** Worst-case scripts for a token count (spec 013b N5): astral CJK, emoji, CJK and markup. */
const WORST_NAME = '𠮷'.repeat(60);
const WORST_OTHER = '😀'.repeat(60);
const WORST_HOUSEHOLD = '漢<'.repeat(40);
/** Worst case for entity escaping: every character becomes `&lt;` (spec 013b, byte caps). */
const MARKUP_NAME = '<'.repeat(60);
const MARKUP_HOUSEHOLD = '<'.repeat(80);

/** An 80-character plan string (the name and food cap). */
const TEXT_80 = 'Pão de mistura com sementes de girassol, linhaça e aveia, fatia média sem côdeas';
if (Array.from(TEXT_80).length !== 80) throw new Error('fixture size');

/**
 * A synthetic plan at the 020 caps that matter to the brief digests: 20 groups, 12 slots of 20
 * exchanges, 40 rules, 500-character notes, every macro stated (daily and per slot), and numbers
 * chosen so every targets block warns (`lowDailyEnergy`, `macroEnergyMismatch`): the most
 * warnings a plan can carry.
 */
export function maxCapDraft(): PlanDraftInput {
  const macros = (
    kcal: number,
    protein: number,
    carbs: number,
    fat: number,
  ): DraftMacroTargets => ({
    kcal: { min: kcal, max: kcal + 100, estimated: true },
    proteinG: { min: protein, max: protein },
    carbsG: { min: carbs, max: carbs },
    fatG: { min: fat, max: fat },
    fibreG: { min: 30, max: 40, estimated: true },
  });
  const groups = Array.from({ length: 20 }, (_, i) => ({
    id: `grupo-${String(i).padStart(2, '0')}-${'x'.repeat(28)}`,
    name: TEXT_80,
    equivalents: Array.from({ length: 3 }, (_, j) => ({
      food: `${String(j)}${TEXT_80.slice(1)}`,
      grams: 999.5,
      measure: TEXT_80,
    })),
  }));
  const slots = Array.from({ length: 12 }, (_, i) => ({
    kind: SLOT_ORDER[i % SLOT_ORDER.length] ?? 'lunch',
    dayTypes: [i < SLOT_ORDER.length ? ('rest' as const) : ('training' as const)],
    exchanges: groups.map((g) => ({ groupId: g.id, portions: 19.75 })),
    targets: macros(100, 200, 500, 150),
    notes: `${TEXT_80}\n`.repeat(6).slice(0, 500),
  }));
  const rules = Array.from({ length: 40 }, (_, i) =>
    i % 2 === 0
      ? {
          kind: 'count' as const,
          id: `regra-${String(i).padStart(2, '0')}`,
          subject: { type: 'group' as const, id: groups[i % 20]?.id ?? '' },
          per: 'week' as const,
          min: 1,
          max: 70,
          text: TEXT_80,
        }
      : { kind: 'note' as const, id: `nota-${String(i).padStart(2, '0')}`, text: TEXT_80 },
  );
  return {
    groups,
    slots,
    daily: { rest: macros(900, 400, 1000, 300), training: macros(1000, 400, 1000, 300) },
    rules,
    tolerance: { pct: 0.25 },
    notes: `${TEXT_80}\n`.repeat(6).slice(0, 500),
  };
}

/** A draft whose every exchange has a string `portions`: far more than 25 `badShape` issues. */
export function badShapeDraft(): unknown {
  const d = maxCapDraft();
  return {
    ...d,
    slots: d.slots.map((s) => ({
      ...s,
      exchanges: s.exchanges.map((x) => ({ ...x, portions: 'x' })),
    })),
  };
}

/** A well-shaped draft whose every equivalent is out of bounds: 60 issues with min and max. */
export function outOfBoundsDraft(): PlanDraftInput {
  const d = maxCapDraft();
  return {
    ...d,
    groups: d.groups.map((g) => ({
      ...g,
      equivalents: g.equivalents.map((e) => ({ ...e, grams: 1001 })),
    })),
  };
}

async function seedNames(names: [string, string, string], plans = false): Promise<{ w: McpWorld }> {
  const t = await createTestDb();
  const w = await seedMcpWorld(t.db, {}, async (ids) => {
    await t.query(`update person set display_name = '${names[0]}' where id = '${ids.personA}'`);
    await t.query(`update person set display_name = '${names[1]}' where id = '${ids.personB}'`);
    await t.query(`update household set name = '${names[2]}' where id = '${ids.h1}'`);
  });
  if (plans) {
    // A has a max-cap active version (v2, on top of a superseded v1) and a max-cap open draft (v3).
    const sdb = scopedDb(t.db, await scopeForPerson(t.db, w.ids.personA));
    const content = fromDraftInput(maxCapDraft());
    await seedActivePlan(sdb, content, '2026-11-30');
    await seedActivePlan(sdb, content, '2026-12-07');
    const saved = await saveDraftFor(sdb, () => new Date('2026-12-08T09:00:00Z'), {
      content,
      source: 'images',
    });
    if (!saved.ok) throw new Error(`budget seed: ${saved.error}`);
    // 29 daily items with a dose; the `create` sample adds the 30th (the active cap).
    for (const name of SUPPLEMENT_NAMES.slice(0, 29)) {
      const r = await createSupplement(
        sdb,
        {
          name,
          dose: { amount: 9999.99, unit: 'mcg' },
          timing: { at: 'withMeal', slot: 'midMorning' },
          frequency: { kind: 'daily' },
        },
        'otherProfessional',
      );
      if (!r.ok) throw new Error('budget seed: supplement');
    }
  }
  return { w };
}

/** 30 distinct 60-character synthetic supplement names (the active-list cap, spec 025h). */
export const SUPPLEMENT_NAMES = Array.from({ length: 30 }, (_, i) =>
  `Suplemento sintético de teste número ${String(i + 1).padStart(2, '0')} com nome muito longo`
    .padEnd(60, 'x')
    .slice(0, 60),
);
for (const n of SUPPLEMENT_NAMES) if (Array.from(n).length !== 60) throw new Error('fixture size');

let world: Promise<{ w: McpWorld }> | undefined;
let worstWorld: Promise<{ w: McpWorld }> | undefined;
let markupWorld: Promise<{ w: McpWorld }> | undefined;

function maxSizeWorld(): Promise<{ w: McpWorld }> {
  return (world ??= seedNames([NAME, OTHER, HOUSEHOLD], true));
}

async function client(kind: 'max' | 'worst' | 'markup' = 'max') {
  const { w } = await (kind === 'worst'
    ? (worstWorld ??= seedNames([WORST_NAME, WORST_OTHER, WORST_HOUSEHOLD]))
    : kind === 'markup'
      ? (markupWorld ??= seedNames([MARKUP_NAME, MARKUP_NAME, MARKUP_HOUSEHOLD]))
      : maxSizeWorld());
  return connectMcp(w.h.app, w.tokens.a);
}

async function contextText(kind: 'max' | 'worst' | 'markup'): Promise<string> {
  const c = await client(kind);
  try {
    const res = await c.callTool({ name: 'context', arguments: {} });
    return res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  } finally {
    await c.close();
  }
}

let toolDefinitions: Promise<ToolDefinition[]> | undefined;
/** Cached: every connection counts against the per-user rate limit (60/min). */
export function listToolDefinitions(): Promise<ToolDefinition[]> {
  return (toolDefinitions ??= fetchToolDefinitions());
}

async function fetchToolDefinitions(): Promise<ToolDefinition[]> {
  const c = await client();
  try {
    const { tools } = await c.listTools();
    return tools.map((tool) => ({
      name: tool.name,
      ...(tool.title ? { title: tool.title } : {}),
      description: tool.description ?? '',
      inputSchema: { ...tool.inputSchema, properties: { ...tool.inputSchema.properties } },
      ...(tool.annotations ? { annotations: { ...tool.annotations } } : {}),
    }));
  } finally {
    await c.close();
  }
}

export async function listPromptNames(): Promise<string[]> {
  const c = await client();
  try {
    const { prompts } = await c.listPrompts();
    return prompts.map((p) => p.name);
  } finally {
    await c.close();
  }
}

async function planRulesTexts(): Promise<{
  get: string;
  saved: string;
  invalid: string;
  bounds: string;
}> {
  const c = await client();
  const text = (r: { content: { type: string; text?: string }[] }) =>
    r.content.map((b) => (b.type === 'text' ? (b.text ?? '') : '')).join('');
  try {
    const get = text(await c.callTool({ name: 'plan_rules', arguments: { action: 'get' } }));
    const digest = JSON.parse(get) as { active: unknown; draft: unknown };
    if (!digest.active || !digest.draft) throw new Error('plan fixture not applied');
    const savedRes = await c.callTool({
      name: 'plan_rules',
      arguments: { action: 'save_draft', source: 'images', draft: maxCapDraft() },
    });
    const saved = text(savedRes);
    const warnings = (textOf(savedRes) as { warnings?: unknown[] }).warnings ?? [];
    if (warnings.length < 16) throw new Error('max warnings fixture not applied');
    const invalidRes = await c.callTool({
      name: 'plan_rules',
      arguments: { action: 'save_draft', draft: badShapeDraft() },
    });
    const invalid = text(invalidRes);
    const body = textOf(invalidRes) as { issues?: unknown[]; shape?: string };
    if (body.issues?.length !== MAX_TOOL_ISSUES || !body.shape)
      throw new Error('invalid fixture not applied');
    const boundsRes = await c.callTool({
      name: 'plan_rules',
      arguments: { action: 'save_draft', draft: outOfBoundsDraft() },
    });
    const b = textOf(boundsRes) as { issues?: unknown[]; more?: number };
    if (b.issues?.length !== MAX_TOOL_ISSUES || !b.more)
      throw new Error('bounds fixture not applied');
    return { get, saved, invalid, bounds: text(boundsRes) };
  } finally {
    await c.close();
  }
}

let logSamples: Promise<BriefSample[]> | undefined;

/** `log` samples (memoised: the `create` call must create once): logged, created, unknown. */
function logTexts(): Promise<BriefSample[]> {
  return (logSamples ??= (async () => {
    const c = await client();
    const text = (r: { content: { type: string; text?: string }[] }) =>
      r.content.map((b) => (b.type === 'text' ? (b.text ?? '') : '')).join('');
    const call = (args: Record<string, unknown>) =>
      c.callTool({ name: 'log', arguments: { action: 'supplement', ...args } });
    try {
      const logged = text(await call({ name: SUPPLEMENT_NAMES[0], status: 'skipped' }));
      const created = text(
        await call({
          name: SUPPLEMENT_NAMES[29],
          create: true,
          dose: { amount: 9999.99, unit: 'mcg' },
        }),
      );
      if (!created.includes('"created":true')) throw new Error('log create fixture not applied');
      const unknownRes = await call({ name: 'Nome que não existe' });
      const known = (textOf(unknownRes) as { known?: unknown[] }).known ?? [];
      if (known.length !== 30) throw new Error('log unknown fixture not applied');
      return [
        { label: 'log.supplement', text: logged },
        { label: 'log.supplement.create', text: created },
        { label: 'log.supplement.unknown', text: text(unknownRes) },
      ];
    } finally {
      await c.close();
    }
  })());
}

/**
 * Worst-case `known` lists (025h): A, B and C each hold 30 active 60-character names made of `<`/`>`
 * (6 emitted bytes each), astral CJK and emoji, with a two-digit suffix so the name keys differ.
 */
const worstLogNames = (unit: string): string[] =>
  Array.from({ length: 30 }, (_, i) => `${unit.repeat(29)}${String(i).padStart(2, '0')}`);
export const WORST_LOG_NAMES = {
  a: worstLogNames('<>'),
  b: worstLogNames('𠮷'.repeat(2)),
  c: worstLogNames('😀'.repeat(2)),
} as const;

let worstLogSamples: Promise<BriefSample[]> | undefined;

function logWorstTexts(): Promise<BriefSample[]> {
  return (worstLogSamples ??= (async () => {
    const t = await createTestDb();
    const w = await seedMcpWorld(t.db);
    const samples: BriefSample[] = [];
    for (const [who, person, app] of [
      ['a', w.ids.personA, w.h.app],
      ['b', w.ids.personB, w.h.app],
      ['c', w.ids.personC, w.hc.app],
    ] as const) {
      const sdb = scopedDb(t.db, await scopeForPerson(t.db, person));
      for (const name of WORST_LOG_NAMES[who]) {
        const r = await createSupplement(
          sdb,
          { name, timing: { at: 'anytime' }, frequency: { kind: 'daily' } },
          'self',
        );
        if (!r.ok) throw new Error('budget seed: worst supplement');
      }
      const c = await connectMcp(app, w.tokens[who]);
      try {
        const res = await c.callTool({
          name: 'log',
          arguments: { action: 'supplement', name: 'Nome que não existe' },
        });
        const text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
        if (!text.includes('unknownSupplement')) throw new Error('log worst fixture not applied');
        samples.push({ label: `log.supplement.unknown.worst-case-${who}`, text });
      } finally {
        await c.close();
      }
    }
    return samples;
  })());
}

/** An 80-character synthetic pt dish name (the 026 name cap), distinct per `n`. */
const dishName = (n: number): string =>
  `Arroz de pato à moda antiga com chouriço, laranja e salsa fresca, travessa ${String(n).padStart(2, '0')}`
    .padEnd(80, 'x')
    .slice(0, 80);

/** A synthetic recipe in model input form with 60 unlinked ingredients (the 026 cap). */
function maxDish(n: number, ing: (k: number) => Record<string, unknown> = () => ({})) {
  return {
    name: dishName(n),
    servings: 4,
    meals: ['lunch', 'dinner'],
    totalMinutes: 90,
    activeMinutes: 40,
    effort: 'medium',
    protein: 'none',
    ingredients: Array.from({ length: 60 }, (_, k) => ({
      name: `Ingrediente sintético ${String(k)}`,
      qty: 1,
      unit: 'unit',
      contains: [],
      ...ing(k),
    })),
    steps: ['Cozinhar.'],
  };
}

let recipeSamples: Promise<BriefSample[]> | undefined;

/**
 * `recipes` add samples (035a2, memoised: the success call adds once): 8 successes each declaring
 * all 15 allergens; 8 failures with 16 max-path `outOfBounds` issues and `more`; 8 `unknownKey`
 * issues plus the shape.
 */
function recipesTexts(): Promise<BriefSample[]> {
  return (recipeSamples ??= (async () => {
    const c = await client();
    const callWith = async (args: Record<string, unknown>) => {
      const res = await c.callTool({ name: 'recipes', arguments: args });
      return {
        text: res.content.map((b) => (b.type === 'text' ? b.text : '')).join(''),
        json: textOf(res) as { added?: number; results?: { more?: number }[]; shape?: string },
      };
    };
    const call = (recipes: unknown[]) => callWith({ action: 'add', recipes });
    try {
      const all = Array.from({ length: MAX_BATCH }, (_, n) => ({
        ...maxDish(n),
        ingredients: [
          { name: 'Ingrediente sintético', qty: 1, unit: 'unit', contains: [...SENSITIVITIES] },
        ],
      }));
      const added = await call(all);
      if (added.json.added !== MAX_BATCH || !added.text.includes('"lactose"'))
        throw new Error('recipes add fixture not applied');
      const bounds = Array.from({ length: MAX_BATCH }, (_, n) =>
        maxDish(10 + n, (k) => (k >= 44 ? { gramsEach: 2001 } : {})),
      );
      const invalid = await call(bounds);
      if (invalid.json.added !== 0 || !invalid.text.includes('ingredients[59].gramsEach'))
        throw new Error('recipes invalid fixture not applied');
      if (invalid.json.results?.[1]?.more !== 16) throw new Error('recipes more not applied');
      const keyed = Array.from({ length: MAX_BATCH }, (_, n) =>
        maxDish(20 + n, (k) => (k >= 56 ? { key: 'x', foodId: 'arroz-cozido' } : {})),
      );
      const shape = await call(keyed);
      if (!shape.json.shape || !shape.text.includes('ingredients[59].foodId'))
        throw new Error('recipes shape fixture not applied');
      // Search and get (035a3): the 8 max pt names above, then names of the worst scripts. The
      // emoji and `<` names sort first (their normalised keys are short).
      const worstNames = ['😀'.repeat(39) + 'a', '<'.repeat(77) + 'aab', '𠮷'.repeat(40)];
      const worst = await call(
        worstNames.map((name) => ({
          ...maxDish(30),
          name,
          ingredients: [{ name: 'Ingrediente sintético', qty: 1, unit: 'unit', contains: [] }],
        })),
      );
      if (worst.json.added !== worstNames.length)
        throw new Error('recipes worst fixture not applied');
      const maxName = dishName(0);
      const page = await callWith({ action: 'search', query: 'arroz' });
      if (!page.text.includes('"next"')) throw new Error('recipes search fixture not applied');
      const worstPage = await callWith({ action: 'search', offset: 1 });
      if (!worstPage.text.includes('\\u003c')) throw new Error('recipes worst search not applied');
      const got = await callWith({ action: 'get', name: maxName });
      if (!got.text.includes('"counts"')) throw new Error('recipes get fixture not applied');
      const gotWorst = await callWith({ action: 'get', name: worstNames[2] });
      if (!gotWorst.text.includes('"counts"')) throw new Error('recipes get worst not applied');
      return [
        { label: 'recipes.search', text: page.text },
        { label: 'recipes.search.worst-case', text: worstPage.text },
        { label: 'recipes.get', text: got.text },
        { label: 'recipes.get.worst-case', text: gotWorst.text },
        { label: 'recipes.add', text: added.text },
        { label: 'recipes.add.invalid', text: invalid.text },
        { label: 'recipes.add.invalid-shape', text: shape.text },
      ];
    } finally {
      await c.close();
    }
  })());
}

/**
 * `context` with `detail: "full"` (025h) at max fixture sizes: 30 entries of 60-character names
 * with a dose and a slot. Not a brief sample; it has its own looser cap.
 */
export async function fullSamples(): Promise<BriefSample[]> {
  await logTexts(); // creates the 30th active item
  const c = await client();
  try {
    const res = await c.callTool({ name: 'context', arguments: { detail: 'full' } });
    const text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    const entries =
      (textOf(res) as { supplements?: { entries?: unknown[] } }).supplements?.entries ?? [];
    if (entries.length !== 30) throw new Error('context full fixture not applied');
    return [{ label: 'context.full', text }];
  } finally {
    await c.close();
  }
}

let bodySamples: Promise<BriefSample[]> | undefined;

/**
 * `body` samples (025b3, memoised: `measure` writes B's rows once): `measure` with a profile and
 * every value, the live `status` brief, the same brief with every flag and a body-fat age (the
 * most a brief can carry), and a `measure` with every profile field wrong (issues plus shape).
 */
function bodyTexts(): Promise<BriefSample[]> {
  return (bodySamples ??= (async () => {
    // B's own data: A's estimate would add a plan fit to A's `context` full sample.
    const { w } = await maxSizeWorld();
    const c = await connectMcp(w.h.app, w.tokens.b);
    const call = async (args: Record<string, unknown>) => {
      const res = await c.callTool({ name: 'body', arguments: args });
      return res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    };
    try {
      const profile = {
        sex: 'female',
        birthYear: 1980,
        heightCm: 229.5,
        dailyActivity: 'onFeet',
        trainingDay: [
          { kind: 'crossfit', minutes: 60, intensity: 'moderate' },
          { kind: 'teamSport', minutes: 60, intensity: 'moderate' },
          { kind: 'strength', minutes: 60, intensity: 'moderate' },
        ],
        trainingDaysPerWeek: 7,
        goal: 'performance',
      };
      const measured = await call({
        action: 'measure',
        weightKg: 99.9,
        bodyFatPct: 59.9,
        waistCm: 199.5,
        profile,
      });
      if (!measured.includes('"training"')) throw new Error('body measure fixture not applied');
      const status = await call({ action: 'status' });
      const d = JSON.parse(status) as Record<string, unknown>;
      if (d.status !== 'ok') throw new Error('body status fixture not applied');
      const max = JSON.stringify({ ...d, flags: [...ESTIMATE_FLAGS], bodyFatDays: 90 });
      const invalid = await call({
        action: 'measure',
        profile: {
          sex: 'x',
          birthYear: 2020.5,
          heightCm: 300.25,
          dailyActivity: 'x',
          trainingDay: Array.from({ length: 3 }, () => ({
            kind: 'x',
            minutes: 0.5,
            intensity: 'x',
          })),
          trainingDaysPerWeek: 9,
          goal: 'x',
          sportContext: 1,
        },
      });
      if (!invalid.includes('"shape"')) throw new Error('body invalid fixture not applied');
      return [
        { label: 'body.measure', text: measured },
        { label: 'body.status', text: status },
        { label: 'body.status.max', text: max },
        { label: 'body.measure.invalid', text: invalid },
      ];
    } finally {
      await c.close();
    }
  })());
}

/**
 * `prices` samples (063b): household C of each world, so A's data stays as the other samples need
 * it. 20 stores of 40-character names (`more`), 5 stale items of 60-character products, the same
 * with worst-case scripts (astral CJK, emoji) and with names that escape (`<`), and the empty list.
 */
function pricesTexts(): Promise<BriefSample[]> {
  return (pricesSamples ??= (async () => {
    const out: BriefSample[] = [];
    let n = 100;
    const tag = (i: number): string => String(i + 10);
    const make = async (
      label: string,
      worldOf: Promise<{ w: McpWorld }>,
      storeName: (i: number) => string,
      productName: (i: number) => string,
    ) => {
      const { w } = await worldOf;
      const who: Who = { app: w.hc.app, cookie: w.cookies.c };
      const c = await connectMcp(w.hc.app, w.tokens.c);
      const call = async (args: Record<string, unknown>) => {
        const res = await c.callTool({ name: 'prices', arguments: args });
        return res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
      };
      try {
        if (label === 'prices')
          out.push({ label: 'prices.estimate.empty', text: await call({ action: 'estimate' }) });
        const ids = await Promise.all(
          Array.from({ length: 20 }, (_, i) => mkStore(who, storeName(i))),
        );
        const old = new Date(Date.now() - 100 * 86_400_000).toISOString().slice(0, 10);
        for (let p = 0; p < 6; p++) {
          const key = await mkProduct(who, productName(p));
          await addItem(who, n++, key, Date.now());
          // Priced (old) at the first store only: `old` at one, `missing` at the rest.
          if (ids[0]) await setPrice(who, ids[0], key, 100 + p * 37, old, 6);
          if (ids[1]) await setPrice(who, ids[1], key, 90 + p * 31, old, 6);
        }
        const estimate = await call({ action: 'estimate' });
        const stale = await call({ action: 'stale' });
        if (!estimate.includes('"more"') || !stale.includes('"more"'))
          throw new Error('prices fixture not applied');
        const suffix =
          label === 'prices' ? '' : `.worst-case${label === 'markup' ? '-markup' : ''}`;
        out.push({ label: `prices.estimate${suffix}`, text: estimate });
        out.push({ label: `prices.stale${suffix}`, text: stale });
        if (label !== 'prices') return;
        // `record` (063c): 20 saved, then 20 failures of every kind with suggestions, then a bad shape.
        const rec = (prices: unknown[]) => call({ action: 'record', origin: 'web', prices });
        const saved = await rec(
          Array.from({ length: 20 }, (_, i) => ({
            store: storeName(i),
            product: productName(i % 6),
            cents: 100 + i,
            loose: true,
          })),
        );
        const errors = await rec(
          Array.from({ length: 20 }, (_, i) => {
            const k = i % 4;
            if (k === 0)
              return { store: storeName(2), product: 'Produto sintetico', cents: 100, loose: true };
            if (k === 1)
              return { store: storeName(2), product: productName(0), cents: 100_000, loose: true };
            if (k === 2)
              return { store: storeName(3), product: productName(1), cents: 100, pack: 'x' };
            return {
              store: 'Loja que nao existe',
              product: productName(1),
              cents: 100,
              loose: true,
            };
          }),
        );
        const shape = await rec([{ nope: 1 }]);
        out.push({ label: 'prices.record', text: saved });
        out.push({ label: 'prices.record.errors', text: errors });
        out.push({ label: 'prices.record.shape', text: shape });
      } finally {
        await c.close();
      }
    };
    const pad = (s: string, len: number) => Array.from(s).slice(0, len).join('');
    await make(
      'prices',
      maxSizeWorld(),
      (i) => pad(`Supermercado de teste numero ${tag(i)} `.padEnd(40, 'x'), 40),
      (i) => pad(`Produto sintetico ${tag(i)} `.padEnd(60, 'y'), 60),
    );
    await make(
      'worst',
      (worstWorld ??= seedNames([WORST_NAME, WORST_OTHER, WORST_HOUSEHOLD])),
      (i) => `${'𠮷'.repeat(10)}${'😀'.repeat(9)}${tag(i)}`,
      (i) => `${'😀'.repeat(14)}${'𠮷'.repeat(14)}${tag(i)}`,
    );
    await make(
      'markup',
      (markupWorld ??= seedNames([MARKUP_NAME, MARKUP_NAME, MARKUP_HOUSEHOLD])),
      (i) => `${'<a'.repeat(19)}${tag(i)}`,
      (i) => `${'<a'.repeat(29)}${tag(i)}`,
    );
    return out;
  })());
}

let pricesSamples: Promise<BriefSample[]> | undefined;

/** `pending.planReview` at its max size (025d): every kind, the max weeks. */
export const MAX_PLAN_REVIEW: PlanReviewPending = {
  k: 'planReview',
  why: [...PLAN_FIT_KINDS],
  weeks: PLAN_REVIEW_MAX_WEEKS,
};

/**
 * A synthetic max-size plan fit (025d full detail): every kind raised (a skipped-slot signal per
 * slot), the largest numbers in `PLAN_FIT_BOUNDS`, six trend weeks of alternating loads.
 */
export function maxPlanFit(): PlanFitDigest {
  const start = '2026-01-05';
  const at = (n: number) => addDays(start, n);
  const slots = [...SLOT_ORDER];
  const big = (n: number): Observation => ({
    at: at(7 * n),
    plan: {
      version: 99999,
      effectiveFrom: '2026-12-31',
      sources: { kcal: 'dietitian', proteinG: 'derivedPartial' },
      slots,
      training: { kcal: 1000, proteinG: 0 },
      rest: { kcal: 1000, proteinG: 0 },
    },
    estimate: {
      training: { kcal: [9980, 9990], proteinG: [980, 990] },
      rest: { kcal: [9980, 9990], proteinG: [980, 990] },
      method: { energy: 'tenHaafWeijs', activityFactor: [1.55, 1.85], proteinGPerKg: [1.6, 2.2] },
    },
    training: { daysPerWeek: 7, minutesPerWeek: 2100 - 15 * (n % 2), source: 'routine' },
  });
  const timeline = Array.from({ length: 31 }, (_, n) => big(n));
  const logged: LoggedWeek[] = slots.flatMap((slot) =>
    Array.from({ length: 30 }, (_, w) => ({ weekStart: at(7 * w), slot, logged: 7, skipped: 6 })),
  );
  const status: PlanFitStatus = {
    kinds: [
      { kind: 'energyBelowEstimate', since: at(20) },
      { kind: 'proteinBelowEstimate', since: at(20) },
      ...slots.map((slot) => ({ kind: 'slotOftenSkipped' as const, slot, since: at(14) })),
    ],
    planVersion: 99999,
  };
  const summary = planFitSummary({ status, timeline, logged, today: at(213) });
  if (!summary || summary.signals.length < 3) throw new Error('plan-fit fixture not applied');
  return { kinds: [...PLAN_FIT_KINDS], muted: 'reviewed', summary };
}

/**
 * The live max `context` brief with `pending.planReview` at its max size, and the live full
 * `context` with a max `planFit` (025d). The fields go where `contextDigest` renders them.
 */
export async function planFitSamples(): Promise<{ brief: BriefSample; full: BriefSample }> {
  const text = await contextText('max');
  const d = JSON.parse(text) as Record<string, unknown>;
  const brief = JSON.stringify({ ...d, pending: [MAX_PLAN_REVIEW] });
  const [full] = await fullSamples();
  const f = JSON.parse(full?.text ?? '{}') as Record<string, unknown>;
  return {
    brief: { label: 'context.planReview', text: brief },
    full: {
      label: 'context.full.planFit',
      text: JSON.stringify({ ...f, pending: [MAX_PLAN_REVIEW], planFit: maxPlanFit() }),
    },
  };
}

/**
 * 032e (spec 032 token-budget AC): the brief responses that read a planned week, in a household
 * whose weeks hold leftovers, meals ahead and carried leftovers. A Sunday batch with 3 fridge days
 * plans this week's leftovers and next Monday to Wednesday as meals ahead; next week takes them
 * over as carried leftovers, and its shopping list (040b) does not buy them again.
 */
let leftoverSamples: Promise<BriefSample[]> | undefined;
export function leftoverWeekSamples(): Promise<BriefSample[]> {
  return (leftoverSamples ??= (async () => {
    const THIS = '2026-12-14';
    const NEXT = '2026-12-21';
    const t = await createTestDb();
    const w = await seedMcpWorld(t.db, { clock: () => new Date('2026-12-14T08:00:00Z') });
    const call = async (method: string, path: string, body: unknown, status: number) => {
      const res = await api(w.h.app, method, path, { cookie: w.cookies.a, body });
      if (res.status !== status) throw new Error(`leftover fixture: ${path} ${String(res.status)}`);
      return res;
    };
    for (const [i, name] of ['Arroz um', 'Arroz dois', 'Arroz três', 'Arroz quatro'].entries())
      await call(
        'POST',
        '/api/recipes',
        {
          content: {
            v: 1,
            name,
            servings: 2,
            meals: ['lunch', 'dinner'],
            totalMinutes: 20,
            activeMinutes: 10,
            effort: 'easy',
            equipment: [],
            protein: i % 2 === 0 ? 'fish' : 'poultry',
            tags: ['rice', 'packable'],
            ingredients: [{ key: 'arroz', name: 'Arroz cozido', qty: 200, unit: 'g' }],
            steps: ['Aquecer o arroz.'],
          },
        },
        201,
      );
    await call(
      'POST',
      '/api/household/context/ops',
      {
        ops: [
          {
            op: 'setRhythm',
            rhythm: { kind: 'batch', batchDays: [6], fridgeDays: 3, useFreezer: false },
          },
        ],
      },
      200,
    );
    await call('POST', `/api/weeks/${THIS}/generate`, { rev: null }, 201);
    await call('POST', `/api/weeks/${NEXT}/generate`, { rev: null }, 201);
    await call('POST', `/api/shopping/${NEXT}/generate`, { rev: null }, 200);
    const docs = await t.query<{ start: string; doc: unknown }>(
      `select start::text as start, doc from week_plan order by start`,
    );
    const [before, after] = docs.map((r) => loadWeekDoc(r.doc, [w.ids.personA, w.ids.personB]));
    const carried =
      after?.ok === true
        ? after.value.meals.filter(
            (m) =>
              m.leftoverOf !== null &&
              (after.value.carryIn ?? []).some((c) => c.key === m.leftoverOf),
          )
        : [];
    if (
      before?.ok !== true ||
      (before.value.ahead ?? []).length === 0 ||
      !before.value.meals.some((m) => m.leftoverOf !== null) ||
      carried.length === 0
    )
      throw new Error('leftover fixture not applied');
    const c = await connectMcp(w.h.app, w.tokens.a);
    const tool = async (name: string, args: Record<string, unknown>) => {
      const res = await c.callTool({ name, arguments: args });
      return res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    };
    try {
      return [
        { label: 'context.week-leftovers', text: await tool('context', {}) },
        {
          label: 'prices.estimate.week-leftovers',
          text: await tool('prices', { action: 'estimate' }),
        },
      ];
    } finally {
      await c.close();
    }
  })());
}

let briefs: Promise<BriefSample[]> | undefined;
/** Cached: each sample set costs many connections against the per-user rate limit (60/min). */
export function briefSamples(): Promise<BriefSample[]> {
  return (briefs ??= buildBriefSamples());
}

async function buildBriefSamples(): Promise<BriefSample[]> {
  const text = await contextText('max');
  if (!text.includes(NAME) || !text.includes(HOUSEHOLD)) throw new Error('fixture not applied');
  const worst = await contextText('worst');
  if (!worst.includes('𠮷') || !worst.includes('😀')) throw new Error('fixture not applied');
  const markup = await contextText('markup');
  if (!markup.includes('&lt;') || markup.includes('<')) throw new Error('fixture not applied');
  if (!text.includes('"draft":{"version":3}')) throw new Error('plan fixture not applied');
  const plan = await planRulesTexts();
  const log = [...(await logTexts()), ...(await logWorstTexts())];
  const recipes = await recipesTexts();
  const body = await bodyTexts();
  const prices = await pricesTexts();
  if (!text.includes('"supplements":{"due":')) throw new Error('supplement fixture not applied');
  return [
    ...log,
    ...recipes,
    ...body,
    ...prices,
    { label: 'plan_rules.get', text: plan.get },
    { label: 'plan_rules.save_draft', text: plan.saved },
    { label: 'plan_rules.save_draft.invalid', text: plan.invalid },
    { label: 'plan_rules.save_draft.invalid-bounds', text: plan.bounds },
    { label: 'context', text },
    { label: 'context.worst-case', text: worst },
    { label: 'context.worst-case-markup', text: markup },
    (await planFitSamples()).brief,
    ...(await leftoverWeekSamples()),
  ];
}
