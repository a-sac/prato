/**
 * Household invites (spec 012a): `POST`/`DELETE /api/household/invite` (owner, behind
 * `requireScope`) and `POST /api/invites/accept` (behind `requireSession` only). Data access only
 * through `c.var.sdb.invites` and `c.var.onboarding.acceptInvite`. Nothing here logs.
 */
import { can } from '@prato/domain';
import { Hono, type MiddlewareHandler } from 'hono';
import { type AuthConfig, isEmailShape, normalizeEmail } from '../auth/config.ts';
import { inviteUrl } from '../db/invite-token.ts';
import type { ScopeEnv } from '../http/scope.ts';

export type InviteEmailCode =
  'INVITE_EMAIL_INVALID' | 'INVITE_EMAIL_SELF' | 'INVITE_EMAIL_NOT_ALLOWED';

/** AC3 checks 2–4, pure: the normalized email, or the first failing code. */
export function parseInviteEmail(
  body: unknown,
  selfEmail: string,
  allowed: readonly string[],
): { ok: true; email: string } | { ok: false; code: InviteEmailCode } {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { ok: false, code: 'INVITE_EMAIL_INVALID' };
  }
  const raw: unknown = (body as { email?: unknown }).email;
  if (typeof raw !== 'string') return { ok: false, code: 'INVITE_EMAIL_INVALID' };
  const email = normalizeEmail(raw);
  if (!isEmailShape(email)) return { ok: false, code: 'INVITE_EMAIL_INVALID' };
  if (email === normalizeEmail(selfEmail)) return { ok: false, code: 'INVITE_EMAIL_SELF' };
  if (!allowed.includes(email)) return { ok: false, code: 'INVITE_EMAIL_NOT_ALLOWED' };
  return { ok: true, email };
}

export interface InviteDeps {
  requireScope: MiddlewareHandler<ScopeEnv>;
  onboarding: MiddlewareHandler<ScopeEnv>;
  /** `baseURL` and `allowedEmails` come only from here, never from request headers. */
  config: Pick<AuthConfig, 'baseURL' | 'allowedEmails'> | null;
}

/** Body as JSON, or null when absent or malformed. */
async function readJson(req: Request): Promise<unknown> {
  try {
    return JSON.parse(await req.text()) as unknown;
  } catch {
    return null;
  }
}

function requireConfig(config: InviteDeps['config']): NonNullable<InviteDeps['config']> {
  if (!config) throw new Error('auth_unconfigured');
  return config;
}

const NO_STORE: MiddlewareHandler<ScopeEnv> = async (c, next) => {
  await next();
  c.header('cache-control', 'no-store');
};

/** Mounted at `/api/household/invite`. */
export function householdInviteRoutes({ requireScope, config }: InviteDeps) {
  const app = new Hono<ScopeEnv>();
  app.use('*', NO_STORE);

  app.post('/', requireScope, async (c) => {
    const { sdb, user } = c.var;
    // AC3.1: decided from the body-independent scope, before any parsing.
    if (!can(sdb.scope.role, 'invite')) return c.json({ code: 'FORBIDDEN_ROLE' }, 403);
    const { baseURL, allowedEmails } = requireConfig(config);
    const parsed = parseInviteEmail(await readJson(c.req.raw), user.email, allowedEmails);
    if (!parsed.ok) return c.json({ code: parsed.code }, 400);
    const result = await sdb.invites.create(parsed.email);
    if (!result.ok) {
      return c.json({ code: result.code }, result.code === 'FORBIDDEN_ROLE' ? 403 : 409);
    }
    return c.json(
      { url: inviteUrl(baseURL, result.token), expiresAt: result.expiresAt.toISOString() },
      201,
    );
  });

  app.delete('/', requireScope, async (c) => {
    const result = await c.var.sdb.invites.revoke();
    if (!result.ok) return c.json({ code: result.code }, 403);
    return c.body(null, 204);
  });

  return app;
}

/** Mounted at `/api/invites`. */
export function inviteAcceptRoutes({ onboarding }: Pick<InviteDeps, 'onboarding'>) {
  const app = new Hono<ScopeEnv>();
  app.use('*', NO_STORE);

  app.post('/accept', onboarding, async (c) => {
    const result = await c.var.onboarding.acceptInvite(() => readJson(c.req.raw));
    if (result.ok) return c.json({ household: result.household, me: result.me }, 201);
    if ('code' in result) return c.json({ code: result.code }, 409);
    // AC7: the one uniform failure, identical for every cause.
    return c.json({ code: 'INVITE_INVALID' }, 400);
  });

  return app;
}
