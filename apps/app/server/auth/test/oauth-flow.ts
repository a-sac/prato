/**
 * Scripted OAuth 2.1 flow for tests (spec 013): runs authorize → sign-in → consent → token
 * through `app.request()`, with a stubbed CIMD document and no network. 013a and 013b reuse
 * `issueTestToken`. All fixtures are synthetic.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { ClientMetadataFetch } from '../auth.ts';
import { CLAUDE_CALLBACK, CLAUDE_CIMD_CLIENT_ID } from '../oauth-policy.ts';
import { authRequest, nextIp, ORIGIN, sessionCookie, type TestApp } from './harness.ts';

export const ISSUER = `${ORIGIN}/api/auth`;
export const RESOURCE = `${ORIGIN}/mcp`;
/** claude.ai's real client id URL; the document served for it in tests is synthetic. */
export const CIMD_CLIENT_ID = CLAUDE_CIMD_CLIENT_ID;
export const LOOPBACK_REDIRECT = 'http://127.0.0.1/callback';
export const LOOPBACK_REDIRECT_PORT = 'http://127.0.0.1:51234/callback';

/** Synthetic CIMD document for `CIMD_CLIENT_ID` (redirect = claude.ai's callback). */
export function cimdDocument(clientId = CIMD_CLIENT_ID, redirectUris = [CLAUDE_CALLBACK]) {
  return {
    client_id: clientId,
    client_name: 'Cliente de teste',
    redirect_uris: redirectUris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  };
}

/** A CIMD transport that serves `docs` by URL and counts fetches; anything else is a 404. */
export function stubMetadataFetch(
  docs: Record<string, unknown> = {
    [CIMD_CLIENT_ID]: cimdDocument(),
  },
): { fetch: ClientMetadataFetch; urls: string[] } {
  const urls: string[] = [];
  const fetch: ClientMetadataFetch = (input) => {
    const url = input instanceof Request ? input.url : String(input);
    urls.push(url);
    const doc = docs[url];
    return Promise.resolve(
      doc === undefined
        ? new Response('not found', { status: 404 })
        : new Response(JSON.stringify(doc), {
            status: 200,
            headers: { 'content-type': 'application/json', 'cache-control': 'max-age=300' },
          }),
    );
  };
  return { fetch, urls };
}

export interface Pkce {
  verifier: string;
  challenge: string;
}

export function pkce(): Pkce {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export interface AuthorizeParams {
  clientId: string;
  redirectUri: string;
  state?: string;
  pkce?: Pkce | null;
  method?: string;
  resource?: string | null | undefined;
  scope?: string;
  extra?: Record<string, string>;
}

export function authorizeUrl(p: AuthorizeParams): string {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: p.clientId,
    redirect_uri: p.redirectUri,
    state: p.state ?? 'estado-1',
    scope: p.scope ?? 'prato offline_access',
  });
  const challenge = p.pkce === undefined ? pkce() : p.pkce;
  if (challenge) {
    q.set('code_challenge', challenge.challenge);
    q.set('code_challenge_method', p.method ?? 'S256');
  }
  const resource = p.resource === undefined ? RESOURCE : p.resource;
  if (resource !== null) q.set('resource', resource);
  for (const [k, v] of Object.entries(p.extra ?? {})) q.set(k, v);
  return `${ISSUER}/oauth2/authorize?${q.toString()}`;
}

export function authorize(app: TestApp, p: AuthorizeParams, cookie?: string): Promise<Response> {
  return Promise.resolve(
    app.request(authorizeUrl(p), {
      method: 'GET',
      headers: { 'x-forwarded-for': nextIp(), ...(cookie ? { cookie } : {}) },
      redirect: 'manual',
    }),
  );
}

/** The signed query (`oauth_query`) of a redirect to the login or consent page. */
export function signedQuery(location: string | null): string {
  return new URL(location ?? '', ORIGIN).search.slice(1);
}

export interface TestUser {
  email: string;
  password: string;
}

export async function signInWithQuery(
  app: TestApp,
  user: TestUser,
  oauthQuery: string,
): Promise<{ res: Response; cookie: string | null; body: unknown }> {
  const res = await authRequest(app, 'POST', '/sign-in/email', {
    email: user.email,
    password: user.password,
    oauth_query: oauthQuery,
  });
  return { res, cookie: sessionCookie(res), body: await res.clone().json() };
}

async function sessionUserId(app: TestApp, cookie: string): Promise<string | null> {
  const res = await authRequest(app, 'GET', '/get-session', undefined, { cookie });
  const body = (await res.json()) as { user?: { id: string } } | null;
  return body?.user?.id ?? null;
}

export async function consent(
  app: TestApp,
  cookie: string,
  oauthQuery: string,
  accept = true,
  origin: string | null = ORIGIN,
  /** `x-prato-consent-user`: undefined = the cookie's own user (as Autorizar sends); null = none. */
  userHeader?: string | null,
): Promise<Response> {
  const user = userHeader === undefined ? await sessionUserId(app, cookie) : userHeader;
  return authRequest(
    app,
    'POST',
    '/oauth2/consent',
    { accept, oauth_query: oauthQuery },
    {
      cookie,
      origin,
      headers: user === null ? {} : { 'x-prato-consent-user': user },
    },
  );
}

export function tokenRequest(
  app: TestApp,
  form: Record<string, string>,
  ip: string = nextIp(),
): Promise<Response> {
  return Promise.resolve(
    app.request(`${ISSUER}/oauth2/token`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-forwarded-for': ip,
        accept: 'application/json',
      },
      body: new URLSearchParams(form).toString(),
    }),
  );
}

export function register(app: TestApp, body: unknown, ip: string = nextIp()): Promise<Response> {
  return Promise.resolve(
    app.request(`${ISSUER}/oauth2/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
      body: JSON.stringify(body),
    }),
  );
}

/** A DCR client like MCP Inspector's: loopback redirect, public, both grants. */
export async function registerDcr(
  app: TestApp,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const res = await register(app, {
    redirect_uris: [LOOPBACK_REDIRECT],
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    client_name: 'Inspector de teste',
    ...extra,
  });
  if (res.status !== 201) throw new Error(`register failed: ${String(res.status)}`);
  const body = (await res.json()) as { client_id: string };
  return body.client_id;
}

export interface FlowResult {
  clientId: string;
  redirectUri: string;
  /** Session cookie of the user after signing in through the flow. */
  cookie: string;
  code: string;
  state: string | null;
  iss: string | null;
  verifier: string;
}

/** AC7 steps 1–3: authorize without a session, sign in with the signed query, accept consent. */
export async function authorizeCode(
  app: TestApp,
  user: TestUser,
  {
    client = 'cimd',
    clientId,
    resource,
    state = 'estado-1',
  }: {
    client?: 'cimd' | 'dcr';
    clientId?: string;
    resource?: string | null;
    state?: string;
  } = {},
): Promise<FlowResult> {
  const id = clientId ?? (client === 'cimd' ? CIMD_CLIENT_ID : await registerDcr(app));
  const redirectUri = client === 'cimd' ? CLAUDE_CALLBACK : LOOPBACK_REDIRECT_PORT;
  const p = pkce();
  const login = await authorize(app, {
    clientId: id,
    redirectUri,
    pkce: p,
    state,
    resource,
  });
  if (login.status !== 302) throw new Error(`authorize: ${String(login.status)}`);
  const signIn = await signInWithQuery(app, user, signedQuery(login.headers.get('location')));
  if (!signIn.cookie) throw new Error(`sign-in: ${String(signIn.res.status)}`);
  const consentUrl = (signIn.body as { url?: string }).url ?? '';
  const res = await consent(app, signIn.cookie, signedQuery(consentUrl));
  if (res.status !== 200) throw new Error(`consent: ${String(res.status)}`);
  const callback = new URL(((await res.json()) as { url: string }).url);
  return {
    clientId: id,
    redirectUri,
    cookie: signIn.cookie,
    code: callback.searchParams.get('code') ?? '',
    state: callback.searchParams.get('state'),
    iss: callback.searchParams.get('iss'),
    verifier: p.verifier,
  };
}

export interface TestToken {
  accessToken: string;
  refreshToken: string;
  clientId: string;
}

/** Runs AC7 end to end and returns the tokens (013a and 013b reuse this). */
export async function issueTestToken(
  app: TestApp,
  user: TestUser,
  opts: { client?: 'cimd' | 'dcr'; clientId?: string } = {},
): Promise<TestToken> {
  const flow = await authorizeCode(app, user, opts);
  const res = await tokenRequest(app, {
    grant_type: 'authorization_code',
    code: flow.code,
    code_verifier: flow.verifier,
    redirect_uri: flow.redirectUri,
    client_id: flow.clientId,
    resource: RESOURCE,
  });
  if (res.status !== 200) throw new Error(`token: ${String(res.status)}`);
  const body = (await res.json()) as { access_token: string; refresh_token: string };
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    clientId: flow.clientId,
  };
}
