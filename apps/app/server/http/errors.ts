/**
 * The only log line for an unexpected route error (spec 012 AC10): the error's class name and, when
 * present, its SQLSTATE. Never the message, the query or its params (Drizzle query errors embed
 * bound params in the message).
 */
const NAME = /^[A-Za-z][A-Za-z0-9]{0,39}$/;
const SQLSTATE = /^[0-9A-Z]{5}$/;

/** The SQLSTATE of an error or its first two causes; the only DB detail any log line carries. */
export function sqlState(err: unknown): string | undefined {
  for (let e: unknown = err, i = 0; typeof e === 'object' && e !== null && i < 3; i++) {
    const code: unknown = (e as { code?: unknown }).code;
    if (typeof code === 'string' && SQLSTATE.test(code)) return code;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

export function errorLogLine(err: unknown): string {
  const name = err instanceof Error && NAME.test(err.name) ? err.name : 'Error';
  const code = sqlState(err);
  return code ? `internal:${name}:${code}` : `internal:${name}`;
}
