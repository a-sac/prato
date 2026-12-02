/**
 * Pure auth configuration (spec 011, AC1). Env is passed in; only `server/vercel.ts` and
 * `server/dev.ts` read `process.env`. Failures carry a reason code only, never an env value.
 */

export type AuthEnvironment = 'local' | 'preview' | 'production';

export interface AuthConfig {
  /** From `VERCEL_ENV`: anything other than preview or production is local. */
  environment: AuthEnvironment;
  secret: string;
  /** 1–2 normalized (trimmed, lowercased) emails. */
  allowedEmails: readonly string[];
  baseURL: string;
  trustedOrigins: readonly string[];
}

export type AuthConfigReason = 'secret' | 'allowlist' | 'origin';

export type AuthConfigResult =
  { ok: true; config: AuthConfig } | { ok: false; reason: AuthConfigReason };

export type AuthEnv = Readonly<Record<string, string | undefined>>;

export const MIN_SECRET_LENGTH = 32;
export const MAX_ALLOWED_EMAILS = 2;
const MAX_EMAIL_LENGTH = 254;
const LOCAL_ORIGIN = 'http://localhost:5173';

/**
 * Basic `local@domain.tld` shape. Deliberately a subset of the shape Better Auth (zod) accepts, so
 * anything that passes here never fails Better Auth's own email check later.
 */
const EMAIL_SHAPE =
  /^[A-Za-z0-9_+-]+(?:\.[A-Za-z0-9_+-]+)*@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;

/** A DNS hostname with at least one dot: no scheme, port, path, userinfo or IP-literal brackets. */
const HOSTNAME =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function isEmailShape(email: string): boolean {
  return email.length <= MAX_EMAIL_LENGTH && EMAIL_SHAPE.test(email);
}

export function isAllowedEmail(config: Pick<AuthConfig, 'allowedEmails'>, raw: string): boolean {
  return config.allowedEmails.includes(normalizeEmail(raw));
}

function parseAllowlist(raw: string | undefined): string[] | null {
  if (raw === undefined) return null;
  const entries = raw.split(',').map(normalizeEmail);
  if (entries.some((e) => !isEmailShape(e))) return null;
  const unique = [...new Set(entries)];
  return unique.length >= 1 && unique.length <= MAX_ALLOWED_EMAILS ? unique : null;
}

function httpsOrigin(host: string | undefined): string | null {
  return host !== undefined && HOSTNAME.test(host) ? `https://${host.toLowerCase()}` : null;
}

type Origins = Pick<AuthConfig, 'environment' | 'baseURL' | 'trustedOrigins'>;

function parseOrigins(env: AuthEnv): Origins | null {
  if (env.VERCEL_ENV === 'production') {
    const base = httpsOrigin(env.VERCEL_PROJECT_PRODUCTION_URL);
    return base ? { environment: 'production', baseURL: base, trustedOrigins: [base] } : null;
  }
  if (env.VERCEL_ENV === 'preview') {
    const base = httpsOrigin(env.VERCEL_BRANCH_URL);
    const deployment = httpsOrigin(env.VERCEL_URL);
    return base && deployment
      ? { environment: 'preview', baseURL: base, trustedOrigins: [...new Set([base, deployment])] }
      : null;
  }
  return { environment: 'local', baseURL: LOCAL_ORIGIN, trustedOrigins: [LOCAL_ORIGIN] };
}

export function parseAuthConfig(env: AuthEnv): AuthConfigResult {
  const secret = env.BETTER_AUTH_SECRET;
  if (secret === undefined || secret.length < MIN_SECRET_LENGTH) {
    return { ok: false, reason: 'secret' };
  }
  const allowedEmails = parseAllowlist(env.ALLOWED_EMAILS);
  if (!allowedEmails) return { ok: false, reason: 'allowlist' };
  const origins = parseOrigins(env);
  if (!origins) return { ok: false, reason: 'origin' };
  return { ok: true, config: { ...origins, secret, allowedEmails } };
}
