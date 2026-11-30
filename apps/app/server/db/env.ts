/**
 * Pure parsing of a Postgres connection URL from the environment (spec 010a, ADR-024). Never
 * throws, never reads `.env*`, never logs. TLS is always verified: whatever `sslmode` the URL
 * carries is replaced by `verify-full`.
 */
export interface DbUrl {
  /** The connection string with `sslmode=verify-full`. */
  url: string;
  /** Lowercased hostname (for the deploy guard hash; never printed). */
  hostname: string;
}

export function parseDbUrl(raw: string | undefined): DbUrl | null {
  if (!raw?.trim()) return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'postgres:' && u.protocol !== 'postgresql:') return null;
  if (!u.hostname) return null;
  u.searchParams.set('sslmode', 'verify-full');
  return { url: u.toString(), hostname: u.hostname.toLowerCase() };
}
