import { addDays, daysBetween, type IsoDate } from '../dates';
import type { Result } from '../result';
import { CONTEXT_BOUNDS } from './bounds';
import {
  add,
  capIssues,
  checkAtt,
  checkBool,
  checkBudget,
  checkCapacity,
  checkDate,
  checkEnum,
  checkEvent,
  checkHouseholdMode,
  checkId,
  checkInt,
  checkMeal,
  checkMember,
  checkMinutes,
  checkPrivateMode,
  checkRange,
  checkRhythm,
  fields,
  isRec,
  join,
  validateHouseholdContext,
  validatePersonContext,
  type ContextIssue,
  type ContextIssueCode,
  type Issues,
} from './validate';
import {
  EQUIPMENT,
  NOVELTY_LEVELS,
  type Attendance,
  type Capacity,
  type CookingRhythm,
  type Equipment,
  type HouseholdContext,
  type HouseholdMode,
  type Meal,
  type NoveltyLevel,
  type PersonContext,
  type PrivateMode,
  type RecurringEvent,
  type Weekday,
} from './types';

type WithOptionalId<T extends { id: string }> = Omit<T, 'id'> & { readonly id?: string };

export type HouseholdOp =
  | { readonly op: 'setEquipment'; readonly item: Equipment; readonly enabled: boolean }
  | { readonly op: 'setRhythm'; readonly rhythm: CookingRhythm }
  | {
      readonly op: 'setCooking';
      readonly weekday: Weekday;
      readonly meal: Meal;
      readonly capacity: Capacity;
    }
  | {
      readonly op: 'setPattern';
      readonly memberId: string;
      readonly weekday: Weekday;
      readonly meal: Meal;
      readonly value: Attendance;
    }
  | {
      readonly op: 'setAttendance';
      readonly memberId: string;
      readonly from: IsoDate;
      readonly to?: IsoDate;
      readonly meals: readonly Meal[];
      readonly value: Attendance | null;
    }
  | {
      readonly op: 'setBusy';
      readonly memberId: string;
      readonly date: IsoDate;
      readonly minutes: number | null;
    }
  | { readonly op: 'putMode'; readonly mode: WithOptionalId<HouseholdMode> }
  | { readonly op: 'removeMode'; readonly id: string }
  | { readonly op: 'putEvent'; readonly event: WithOptionalId<RecurringEvent> }
  | { readonly op: 'removeEvent'; readonly id: string }
  | { readonly op: 'setBudget'; readonly cents: number | null }
  | { readonly op: 'setMainStore'; readonly storeId: string | null }
  | { readonly op: 'setNovelty'; readonly level: NoveltyLevel };

export type PersonOp =
  | {
      readonly op: 'putPrivateMode';
      readonly mode:
        | WithOptionalId<Extract<PrivateMode, { kind: 'sick' }>>
        | WithOptionalId<Extract<PrivateMode, { kind: 'freeMeal' }>>;
    }
  | { readonly op: 'removePrivateMode'; readonly id: string };

export interface OpsContext {
  readonly memberIds: readonly string[];
  readonly newId: () => string;
  /** The household's live store ids; when given, `setMainStore` must name one of them. */
  readonly storeIds?: readonly string[];
}

const HOUSEHOLD_OPS = [
  'setEquipment',
  'setRhythm',
  'setCooking',
  'setPattern',
  'setAttendance',
  'setBusy',
  'putMode',
  'removeMode',
  'putEvent',
  'removeEvent',
  'setBudget',
  'setMainStore',
  'setNovelty',
] as const;
const PERSON_OPS = ['putPrivateMode', 'removePrivateMode'] as const;
const MEAL_ORDER: Record<Meal, number> = { lunch: 0, dinner: 1 };
const MEAL_COUNT = Object.keys(MEAL_ORDER).length;

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const byId = <T extends { id: string }>(a: T, b: T): number => cmp(a.id, b.id);

const weekday = (v: unknown, p: string, i: Issues) => checkInt(v, p, i, 0, 6);
const nullable = (v: unknown, fn: () => void): void => {
  if (v !== null) fn();
};

/** Payload checks depend only on the op and `memberIds`. */
function checkHouseholdOp(
  o: unknown,
  p: string,
  issues: Issues,
  memberIds: readonly string[],
  storeIds?: readonly string[],
): void {
  if (!isRec(o)) {
    add(issues, 'badShape', p);
    return;
  }
  const kind = checkEnum(o.op, join(p, 'op'), issues, HOUSEHOLD_OPS);
  const member = (x: unknown, q: string) => void checkMember(x, q, issues, memberIds);
  const id = (x: unknown, q: string) => void checkId(x, q, issues);
  const op = { check: () => undefined };
  switch (kind) {
    case undefined:
      return;
    case 'setEquipment': {
      fields(o, p, issues, {
        op,
        item: {
          check: (x, q) => {
            if (typeof x !== 'string' || !(EQUIPMENT as readonly string[]).includes(x))
              add(issues, 'unknownEquipment', q);
          },
        },
        enabled: { check: (x, q) => void checkBool(x, q, issues) },
      });
      return;
    }
    case 'setRhythm': {
      fields(o, p, issues, {
        op,
        rhythm: {
          check: (x, q) => {
            checkRhythm(x, q, issues, undefined);
          },
        },
      });
      return;
    }
    case 'setCooking': {
      fields(o, p, issues, {
        op,
        weekday: { check: (x, q) => void weekday(x, q, issues) },
        meal: { check: (x, q) => void checkMeal(x, q, issues) },
        capacity: {
          check: (x, q) => {
            checkCapacity(x, q, issues, memberIds);
          },
        },
      });
      return;
    }
    case 'setPattern': {
      fields(o, p, issues, {
        op,
        memberId: { check: member },
        weekday: { check: (x, q) => void weekday(x, q, issues) },
        meal: { check: (x, q) => void checkMeal(x, q, issues) },
        value: { check: (x, q) => void checkAtt(x, q, issues, o.meal as string) },
      });
      return;
    }
    case 'setAttendance': {
      let from: string | undefined;
      let to: string | undefined;
      let hasDinner = false;
      fields(o, p, issues, {
        op,
        memberId: { check: member },
        from: { check: (x, q) => void (from = checkDate(x, q, issues)) },
        to: { opt: true, check: (x, q) => void (to = checkDate(x, q, issues)) },
        meals: {
          check: (x, q) => {
            if (!Array.isArray(x) || x.length === 0) {
              add(issues, 'badShape', q);
              return;
            }
            if (x.length > MEAL_COUNT) {
              add(issues, 'tooMany', q, { max: MEAL_COUNT });
              return;
            }
            const seen = new Set<unknown>();
            x.forEach((m, i) => {
              if (checkMeal(m, join(q, i), issues) === 'dinner') hasDinner = true;
              if (seen.has(m)) add(issues, 'duplicateEntry', join(q, i));
              seen.add(m);
            });
          },
        },
        value: {
          check: (x, q) => {
            nullable(x, () => void checkAtt(x, q, issues, hasDinner ? 'dinner' : 'lunch'));
          },
        },
      });
      checkRange(from, to ?? from, join(p, 'to'), issues, true);
      return;
    }
    case 'setBusy': {
      fields(o, p, issues, {
        op,
        memberId: { check: member },
        date: { check: (x, q) => void checkDate(x, q, issues) },
        minutes: {
          check: (x, q) => {
            nullable(x, () => void checkMinutes(x, q, issues));
          },
        },
      });
      return;
    }
    case 'putMode': {
      fields(o, p, issues, {
        op,
        mode: { check: (x, q) => void checkHouseholdMode(x, q, issues, false) },
      });
      return;
    }
    case 'putEvent': {
      fields(o, p, issues, {
        op,
        event: { check: (x, q) => void checkEvent(x, q, issues, memberIds, false) },
      });
      return;
    }
    case 'setBudget': {
      fields(o, p, issues, {
        op,
        cents: {
          check: (x, q) => {
            if (x !== null) checkBudget(x, q, issues);
          },
        },
      });
      return;
    }
    case 'setMainStore': {
      fields(o, p, issues, {
        op,
        storeId: {
          check: (x, q) => {
            if (x === null) return;
            if (checkId(x, q, issues) !== undefined && storeIds && !storeIds.includes(x as string))
              add(issues, 'unknownStore', q);
          },
        },
      });
      return;
    }
    case 'setNovelty': {
      fields(o, p, issues, {
        op,
        level: { check: (x, q) => void checkEnum(x, q, issues, NOVELTY_LEVELS) },
      });
      return;
    }
    case 'removeMode':
    case 'removeEvent': {
      fields(o, p, issues, { op, id: { check: id } });
      return;
    }
  }
}

function checkPersonOp(o: unknown, p: string, issues: Issues): void {
  if (!isRec(o)) {
    add(issues, 'badShape', p);
    return;
  }
  const kind = checkEnum(o.op, join(p, 'op'), issues, PERSON_OPS);
  const op = { check: () => undefined };
  if (kind === 'putPrivateMode')
    fields(o, p, issues, {
      op,
      mode: { check: (x, q) => void checkPrivateMode(x, q, issues, false) },
    });
  else if (kind === 'removePrivateMode')
    fields(o, p, issues, { op, id: { check: (x, q) => void checkId(x, q, issues) } });
}

/** Trim labels before checking and storing (spec: labels are trimmed on write). */
function normalize<T>(o: T): T {
  if (!isRec(o) || o.op !== 'putEvent' || !isRec(o.event)) return o;
  const e = o.event;
  return typeof e.label === 'string' ? { ...o, event: { ...e, label: e.label.trim() } } : o;
}

function canonical(doc: HouseholdContext): HouseholdContext {
  return {
    ...doc,
    equipment: EQUIPMENT.filter((e) => doc.equipment.includes(e)),
    rhythm: { ...doc.rhythm, batchDays: [...doc.rhythm.batchDays].sort((a, b) => a - b) },
    attendance: [...doc.attendance].sort(
      (a, b) =>
        cmp(a.date, b.date) ||
        MEAL_ORDER[a.meal] - MEAL_ORDER[b.meal] ||
        cmp(a.memberId, b.memberId),
    ),
    busy: [...doc.busy].sort((a, b) => cmp(a.date, b.date) || cmp(a.memberId, b.memberId)),
    modes: [...doc.modes].sort(byId),
    events: [...doc.events].sort(byId),
  };
}

const invalid = (issues: readonly ContextIssue[]) =>
  ({ ok: false, error: 'invalid', issues: capIssues([...issues]) }) as const;

function checkAllOps(
  ops: unknown,
  issues: Issues,
  check: (o: unknown, p: string) => void,
): ops is readonly unknown[] {
  if (!Array.isArray(ops)) {
    add(issues, 'badShape', 'ops');
    return false;
  }
  if (ops.length > CONTEXT_BOUNDS.maxOps) {
    add(issues, 'tooMany', 'ops', { max: CONTEXT_BOUNDS.maxOps });
    return false;
  }
  ops.forEach((o, i) => {
    check(o, `ops[${String(i)}]`);
  });
  return true;
}

/** Explicit ids are upserts; a generated id must be well formed and must not overwrite an entry. */
function resolveId(
  explicit: string | undefined,
  existing: ReadonlyMap<string, unknown>,
  newId: () => string,
  i: number,
  issues: Issues,
): string | undefined {
  if (explicit !== undefined) return explicit;
  const id = newId();
  const p = `ops[${String(i)}].id`;
  if (!checkId(id, p, issues)) return undefined;
  if (existing.has(id)) {
    add(issues, 'duplicateId', p);
    return undefined;
  }
  return id;
}

export function applyHouseholdOps(
  doc: unknown,
  ops: readonly HouseholdOp[],
  ctx: OpsContext,
): Result<HouseholdContext, 'invalid', ContextIssueCode> {
  const before = validateHouseholdContext(doc, ctx.memberIds);
  if (!before.ok) return invalid(before.errors);
  const issues: Issues = [];
  const norm: readonly HouseholdOp[] = Array.isArray(ops)
    ? (ops as readonly HouseholdOp[]).map((o) => normalize(o))
    : ops;
  if (
    !checkAllOps(norm, issues, (o, p) => {
      checkHouseholdOp(o, p, issues, ctx.memberIds, ctx.storeIds);
    })
  )
    return invalid(issues);
  if (issues.length > 0) return invalid(issues);

  const d = doc as HouseholdContext;
  let equipment: Equipment[] = [...d.equipment];
  let rhythm: CookingRhythm = d.rhythm;
  const cooking = d.cooking.map((c) => ({ ...c })) as Record<Meal, Capacity>[];
  const pattern: Record<string, HouseholdContext['pattern'][string]> = { ...d.pattern };
  const attKey = (m: string, date: string, meal: string) => JSON.stringify([m, date, meal]);
  const att = new Map(d.attendance.map((a) => [attKey(a.memberId, a.date, a.meal), a]));
  const busy = new Map(d.busy.map((b) => [JSON.stringify([b.memberId, b.date]), b]));
  const modes = new Map(d.modes.map((m) => [m.id, m]));
  const events = new Map(d.events.map((e) => [e.id, e]));
  let budgetCents = d.shopping?.budgetCents ?? null;
  let mainStoreId = d.shopping?.mainStoreId ?? null;
  let shoppingTouched = false;
  let novelty = d.novelty;

  for (const [i, o] of norm.entries()) {
    switch (o.op) {
      case 'setEquipment':
        equipment = equipment.filter((e) => e !== o.item);
        if (o.enabled) equipment.push(o.item);
        break;
      case 'setRhythm':
        rhythm = o.rhythm;
        break;
      case 'setCooking':
        cooking[o.weekday] = { ...cooking[o.weekday], [o.meal]: o.capacity } as Record<
          Meal,
          Capacity
        >;
        break;
      case 'setPattern': {
        const rows = [...(pattern[o.memberId] as unknown as Record<Meal, Attendance>[])];
        rows[o.weekday] = { ...rows[o.weekday], [o.meal]: o.value } as Record<Meal, Attendance>;
        pattern[o.memberId] = rows as unknown as HouseholdContext['pattern'][string];
        break;
      }
      case 'setAttendance': {
        const to = o.to ?? o.from;
        for (let n = daysBetween(o.from, to), i = 0; i <= n; i++) {
          const date = addDays(o.from, i);
          for (const meal of o.meals) {
            const k = attKey(o.memberId, date, meal);
            if (o.value === null) att.delete(k);
            else att.set(k, { memberId: o.memberId, date, meal, value: o.value });
          }
        }
        break;
      }
      case 'setBusy': {
        const k = JSON.stringify([o.memberId, o.date]);
        if (o.minutes === null) busy.delete(k);
        else busy.set(k, { memberId: o.memberId, date: o.date, minutes: o.minutes });
        break;
      }
      case 'putMode': {
        const id = resolveId(o.mode.id, modes, ctx.newId, i, issues);
        if (id !== undefined) modes.set(id, { ...o.mode, id });
        break;
      }
      case 'removeMode':
        modes.delete(o.id);
        break;
      case 'putEvent': {
        const id = resolveId(o.event.id, events, ctx.newId, i, issues);
        if (id !== undefined) events.set(id, { ...o.event, id });
        break;
      }
      case 'removeEvent':
        events.delete(o.id);
        break;
      case 'setBudget':
        budgetCents = o.cents;
        shoppingTouched = true;
        break;
      case 'setMainStore':
        mainStoreId = o.storeId;
        shoppingTouched = true;
        break;
      case 'setNovelty':
        novelty = o.level;
        break;
    }
  }

  if (issues.length > 0) return invalid(issues);

  const { shopping: keptShopping, ...withNovelty } = d;
  const rest = { ...withNovelty };
  delete rest.novelty;
  const shopping = shoppingTouched
    ? budgetCents === null && mainStoreId === null
      ? undefined
      : { budgetCents, mainStoreId }
    : keptShopping;
  const next = canonical({
    ...rest,
    equipment,
    rhythm,
    cooking: cooking as unknown as HouseholdContext['cooking'],
    pattern,
    attendance: [...att.values()],
    busy: [...busy.values()],
    modes: [...modes.values()],
    events: [...events.values()],
    ...(shopping ? { shopping } : {}),
    ...(novelty ? { novelty } : {}),
  });
  const after = validateHouseholdContext(next, ctx.memberIds);
  return after.ok ? { ok: true, value: next } : invalid(after.errors);
}

export function applyPersonOps(
  doc: unknown,
  ops: readonly PersonOp[],
  ctx: Pick<OpsContext, 'newId'>,
): Result<PersonContext, 'invalid', ContextIssueCode> {
  const before = validatePersonContext(doc);
  if (!before.ok) return invalid(before.errors);
  const issues: Issues = [];
  if (
    !checkAllOps(ops, issues, (o, p) => {
      checkPersonOp(o, p, issues);
    })
  )
    return invalid(issues);
  if (issues.length > 0) return invalid(issues);

  const modes = new Map((doc as PersonContext).modes.map((m) => [m.id, m]));
  for (const [i, o] of ops.entries()) {
    if (o.op === 'putPrivateMode') {
      const id = resolveId(o.mode.id, modes, ctx.newId, i, issues);
      if (id !== undefined) modes.set(id, { ...o.mode, id });
    } else modes.delete(o.id);
  }
  if (issues.length > 0) return invalid(issues);
  const next: PersonContext = { v: 1, modes: [...modes.values()].sort(byId) };
  const after = validatePersonContext(next);
  return after.ok ? { ok: true, value: next } : invalid(after.errors);
}
