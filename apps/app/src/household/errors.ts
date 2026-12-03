/**
 * Household error → what the screen does (spec 012c AC3 and AC8, 012e AC14 and AC15). Pure and total: any status and
 * code map to a catalog key or an outcome, and a raw code is never shown.
 */
import type { MessageKey } from '@/i18n';
import type { HouseholdError } from './api.ts';

export type CreateFailure =
  { kind: 'already' } | { kind: 'name'; key: MessageKey } | { kind: 'form'; key: MessageKey };

const codeOf = (e: HouseholdError) => (e === 'network' ? undefined : e.code);
const statusOf = (e: HouseholdError) => (e === 'network' ? 0 : e.status);

export function createFailure(error: HouseholdError): CreateFailure {
  switch (codeOf(error)) {
    case 'ALREADY_IN_HOUSEHOLD':
      return { kind: 'already' };
    case 'INVITE_PENDING':
      return { kind: 'form', key: 'screens.household.create.errors.invitePending' };
    case 'INVALID_HOUSEHOLD_NAME':
      return { kind: 'name', key: 'screens.household.create.errors.nameTooLong' };
    default:
      return { kind: 'form', key: 'screens.household.create.errors.failed' };
  }
}

/**
 * `invalid`: any 400, whatever the body (the server's one uniform answer); the token is dropped.
 * `already`: the caller is in a household; the token is dropped. `retry`: anything else (offline,
 * network, 5xx, …); the token is kept.
 */
export type AcceptFailure = 'invalid' | 'already' | 'retry';

export function acceptFailure(error: HouseholdError): AcceptFailure {
  const status = statusOf(error);
  if (status === 400) return 'invalid';
  if (status === 409 && codeOf(error) === 'ALREADY_IN_HOUSEHOLD') return 'already';
  return 'retry';
}

/**
 * `field`: shown on the email field (or the name field for rename), with focus. `refetch`: a
 * Notice, and the household is refetched (the panel may no longer apply). `form`: a Notice.
 */
export interface FormFailure {
  kind: 'field' | 'refetch' | 'form';
  key: MessageKey;
}

/** Invite creation (012e AC14). Total: anything unknown is the generic failure. */
export function inviteFailure(error: HouseholdError): FormFailure {
  switch (codeOf(error)) {
    case 'INVITE_EMAIL_INVALID':
      return { kind: 'field', key: 'screens.household.invite.errors.emailInvalid' };
    case 'INVITE_EMAIL_SELF':
      return { kind: 'field', key: 'screens.household.invite.errors.emailSelf' };
    case 'INVITE_EMAIL_NOT_ALLOWED':
      return { kind: 'field', key: 'screens.household.invite.errors.emailNotAllowed' };
    case 'HOUSEHOLD_FULL':
      return { kind: 'refetch', key: 'screens.household.invite.errors.full' };
    case 'FORBIDDEN_ROLE':
      return { kind: 'refetch', key: 'screens.household.invite.errors.forbidden' };
    default:
      return { kind: 'form', key: 'screens.household.invite.errors.failed' };
  }
}

/** Rename (012e AC15). A role change since load refetches, so the field goes away. */
export function renameFailure(error: HouseholdError): FormFailure {
  switch (codeOf(error)) {
    case 'INVALID_HOUSEHOLD_NAME':
      return { kind: 'field', key: 'screens.household.rename.errors.nameTooLong' };
    case 'FORBIDDEN_ROLE':
      return { kind: 'refetch', key: 'screens.household.rename.errors.failed' };
    default:
      return { kind: 'form', key: 'screens.household.rename.errors.failed' };
  }
}
