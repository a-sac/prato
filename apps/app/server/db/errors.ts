/** SQLSTATE predicates for trusted-zone and store code (spec 029b). Reuses 012's extraction. */
import { sqlState } from '../http/errors.ts';

/** `23505` on the error or one of its first causes (Drizzle wraps the driver error). */
export function isUniqueViolation(err: unknown): boolean {
  return sqlState(err) === '23505';
}

/** Runs `fn`, retrying once when a parallel writer wins a unique index (the retry then reads it). */
export async function retryOnUnique<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (isUniqueViolation(err)) return fn();
    throw err;
  }
}
