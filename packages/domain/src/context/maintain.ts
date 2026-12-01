import { daysBetween, type IsoDate } from '../dates';
import type { Result } from '../result';
import { CONTEXT_BOUNDS } from './bounds';
import { defaultHouseholdContext, defaultPersonContext } from './defaults';
import { EQUIPMENT, type HouseholdContext, type PersonContext, type WeekCooking } from './types';
import {
  type ContextIssueCode,
  isRec,
  validateHouseholdContext,
  validatePersonContext,
} from './validate';

const stale = (end: IsoDate, today: IsoDate): boolean =>
  daysBetween(end, today) > CONTEXT_BOUNDS.pruneAfterDays;

/** Drops entries that ended more than 14 days before `today`. */
export function pruneContext(doc: HouseholdContext, today: IsoDate): HouseholdContext;
export function pruneContext(doc: PersonContext, today: IsoDate): PersonContext;
export function pruneContext(
  doc: HouseholdContext | PersonContext,
  today: IsoDate,
): HouseholdContext | PersonContext {
  if ('events' in doc) {
    return {
      ...doc,
      attendance: doc.attendance.filter((a) => !stale(a.date, today)),
      busy: doc.busy.filter((b) => !stale(b.date, today)),
      modes: doc.modes.filter((m) => !stale(m.to, today)),
      events: doc.events.filter((e) => e.until === undefined || !stale(e.until, today)),
    };
  }
  return {
    ...doc,
    modes: doc.modes.filter((m) => !stale(m.kind === 'sick' ? m.to : m.date, today)),
  };
}

/** Aligns a shape-valid document with the current membership. */
export function sanitizeHouseholdContext(
  doc: HouseholdContext,
  memberIds: readonly string[],
): HouseholdContext {
  const isMember = (m: string): boolean => memberIds.includes(m);
  const defaults = defaultHouseholdContext(memberIds);
  const pattern: Record<string, HouseholdContext['pattern'][string]> = {};
  for (const m of memberIds) {
    const row = doc.pattern[m] ?? defaults.pattern[m];
    if (row) pattern[m] = row;
  }
  const fixCook = (c: { cook: string; minutes: number }) =>
    c.cook === 'either' || isMember(c.cook) ? c : { ...c, cook: 'either' };
  return {
    ...doc,
    equipment: doc.equipment.filter((e) => (EQUIPMENT as readonly string[]).includes(e)),
    cooking: doc.cooking.map((d) => ({
      lunch: fixCook(d.lunch),
      dinner: fixCook(d.dinner),
    })) as unknown as WeekCooking,
    pattern,
    attendance: doc.attendance.filter((a) => isMember(a.memberId)),
    busy: doc.busy.filter((b) => isMember(b.memberId)),
    events: doc.events
      .map((e) => ({ ...e, members: e.members.filter(isMember) }))
      .filter((e) => e.members.length > 0),
  };
}

type Loaded<T> = Result<T, 'invalid', ContextIssueCode>;

/**
 * A stored household document (untrusted `jsonb`, or `null` when none) made ready for use (029b
 * AC4): validated against the membership it was written for (its own `pattern` keys), aligned
 * with `memberIds`, then pruned. The single place where a future `v: 2` document is upgraded.
 * Never throws; idempotent on its own output.
 */
export function loadHouseholdContext(
  raw: unknown,
  memberIds: readonly string[],
  today: IsoDate,
): Loaded<HouseholdContext> {
  if (raw === null) return { ok: true, value: defaultHouseholdContext(memberIds) };
  const pattern = isRec(raw) && Object.hasOwn(raw, 'pattern') ? raw.pattern : undefined;
  const writtenFor = isRec(pattern) ? Object.keys(pattern) : [];
  const stored = validateHouseholdContext(raw, writtenFor);
  if (!stored.ok) return { ok: false, error: 'invalid', issues: stored.errors };
  const doc = pruneContext(sanitizeHouseholdContext(raw as HouseholdContext, memberIds), today);
  const check = validateHouseholdContext(doc, memberIds);
  return check.ok
    ? { ok: true, value: doc }
    : { ok: false, error: 'invalid', issues: check.errors };
}

/** A stored person document (or `null`) validated and pruned (029b AC4). Never throws. */
export function loadPersonContext(raw: unknown, today: IsoDate): Loaded<PersonContext> {
  if (raw === null) return { ok: true, value: defaultPersonContext() };
  const stored = validatePersonContext(raw);
  if (!stored.ok) return { ok: false, error: 'invalid', issues: stored.errors };
  return { ok: true, value: pruneContext(raw as PersonContext, today) };
}
