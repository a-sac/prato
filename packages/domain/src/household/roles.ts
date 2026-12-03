/** Household roles and what each may do (spec 012a `invite`; spec 012b `renameHousehold`). */

export const HOUSEHOLD_ROLES = ['owner', 'partner'] as const;
export type HouseholdRole = (typeof HOUSEHOLD_ROLES)[number];

/**
 * `invite`: create, revoke and see the household's invite.
 * `renameHousehold`: change the household's name.
 */
export const HOUSEHOLD_ACTIONS = ['invite', 'renameHousehold'] as const;
export type HouseholdAction = (typeof HOUSEHOLD_ACTIONS)[number];

const ALLOWED: Readonly<Record<HouseholdRole, readonly HouseholdAction[]>> = {
  owner: HOUSEHOLD_ACTIONS,
  partner: [],
};

/** Whether `role` may perform `action`. Unknown roles may do nothing. */
export function can(role: HouseholdRole, action: HouseholdAction): boolean {
  return Object.hasOwn(ALLOWED, role) && ALLOWED[role].includes(action);
}
