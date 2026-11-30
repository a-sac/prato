import { daysBetween, type IsoDate } from '../dates';
import { CONTEXT_BOUNDS } from './bounds';
import { defaultHouseholdContext } from './defaults';
import { EQUIPMENT, type HouseholdContext, type PersonContext, type WeekCooking } from './types';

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
