/** Household roles and what each may do (spec 012a; 012b adds `renameHousehold`). */

export const HOUSEHOLD_ROLES = ['owner', 'partner'] as const;
export type HouseholdRole = (typeof HOUSEHOLD_ROLES)[number];

/** `invite`: create, revoke and see the household's invite. */
export const HOUSEHOLD_ACTIONS = ['invite'] as const;
export type HouseholdAction = (typeof HOUSEHOLD_ACTIONS)[number];

const ALLOWED: Readonly<Record<HouseholdRole, readonly HouseholdAction[]>> = {
  owner: HOUSEHOLD_ACTIONS,
  partner: [],
};

export function can(role: HouseholdRole, action: HouseholdAction): boolean {
  return Object.hasOwn(ALLOWED, role) && ALLOWED[role].includes(action);
}
