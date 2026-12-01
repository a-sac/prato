/** Household roles and what each may do (spec 012b; 012a adds its invite actions here). */
export type HouseholdRole = 'owner' | 'partner';

export const HOUSEHOLD_ACTIONS = ['renameHousehold'] as const;
export type HouseholdAction = (typeof HOUSEHOLD_ACTIONS)[number];

const ALLOWED: Readonly<Record<HouseholdAction, readonly HouseholdRole[]>> = {
  renameHousehold: ['owner'],
};

/** Whether `role` may perform `action`. Unknown roles may do nothing. */
export function can(role: HouseholdRole, action: HouseholdAction): boolean {
  return ALLOWED[action].includes(role);
}
