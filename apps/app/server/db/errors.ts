/** SQLSTATE predicates for trusted-zone and store code (spec 029b). Reuses 012's extraction. */
import { sqlState } from '../http/errors.ts';

/** `23505` on the error or one of its first causes (Drizzle wraps the driver error). */
export function isUniqueViolation(err: unknown): boolean {
  return sqlState(err) === '23505';
}
