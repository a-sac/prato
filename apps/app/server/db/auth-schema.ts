import { relations, sql } from 'drizzle-orm';
import {
  pgTable,
  text,
  bigint,
  timestamp,
  boolean,
  integer,
  uuid,
  jsonb,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const auth_user = pgTable('auth_user', {
  id: uuid('id')
    .default(sql`pg_catalog.gen_random_uuid()`)
    .primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').default(false).notNull(),
  image: text('image'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .$onUpdate(() => /* @__PURE__ */ new Date())
    .notNull(),
});

export const auth_session = pgTable(
  'auth_session',
  {
    id: uuid('id')
      .default(sql`pg_catalog.gen_random_uuid()`)
      .primaryKey(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    token: text('token').notNull().unique(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: uuid('user_id')
      .notNull()
      .references(() => auth_user.id, { onDelete: 'cascade' }),
  },
  (table) => [index('auth_session_userId_idx').on(table.userId)],
);

export const auth_account = pgTable(
  'auth_account',
  {
    id: uuid('id')
      .default(sql`pg_catalog.gen_random_uuid()`)
      .primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => auth_user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at', { withTimezone: true }),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at', { withTimezone: true }),
    scope: text('scope'),
    password: text('password'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index('auth_account_userId_idx').on(table.userId)],
);

export const auth_verification = pgTable(
  'auth_verification',
  {
    id: uuid('id')
      .default(sql`pg_catalog.gen_random_uuid()`)
      .primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index('auth_verification_identifier_idx').on(table.identifier)],
);

export const auth_jwks = pgTable('auth_jwks', {
  id: uuid('id')
    .default(sql`pg_catalog.gen_random_uuid()`)
    .primaryKey(),
  publicKey: text('public_key').notNull(),
  privateKey: text('private_key').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  alg: text('alg'),
  crv: text('crv'),
});

export const oauth_client = pgTable(
  'oauth_client',
  {
    id: uuid('id')
      .default(sql`pg_catalog.gen_random_uuid()`)
      .primaryKey(),
    clientId: text('client_id').notNull().unique(),
    clientSecret: text('client_secret'),
    clientDiscoveryId: text('client_discovery_id'),
    disabled: boolean('disabled').default(false),
    skipConsent: boolean('skip_consent'),
    enableEndSession: boolean('enable_end_session'),
    subjectType: text('subject_type'),
    scopes: text('scopes').array(),
    clientCredentialsScopes: text('client_credentials_scopes').array().default([]),
    userId: uuid('user_id').references(() => auth_user.id, {
      onDelete: 'cascade',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }),
    name: text('name'),
    uri: text('uri'),
    icon: text('icon'),
    contacts: text('contacts').array(),
    tos: text('tos'),
    policy: text('policy'),
    softwareId: text('software_id'),
    softwareVersion: text('software_version'),
    softwareStatement: text('software_statement'),
    redirectUris: text('redirect_uris').array().notNull(),
    postLogoutRedirectUris: text('post_logout_redirect_uris').array(),
    backchannelLogoutUri: text('backchannel_logout_uri'),
    backchannelLogoutSessionRequired: boolean('backchannel_logout_session_required'),
    tokenEndpointAuthMethod: text('token_endpoint_auth_method'),
    applicationType: text('application_type'),
    jwks: text('jwks'),
    jwksUri: text('jwks_uri'),
    grantTypes: text('grant_types').array(),
    responseTypes: text('response_types').array(),
    requirePKCE: boolean('require_pkce'),
    dpopBoundAccessTokens: boolean('dpop_bound_access_tokens').default(false),
    referenceId: text('reference_id'),
    metadata: jsonb('metadata'),
  },
  (table) => [index('oauth_client_userId_idx').on(table.userId)],
);

export const oauth_resource = pgTable('oauth_resource', {
  id: uuid('id')
    .default(sql`pg_catalog.gen_random_uuid()`)
    .primaryKey(),
  identifier: text('identifier').notNull().unique(),
  name: text('name').notNull(),
  accessTokenTtl: integer('access_token_ttl'),
  refreshTokenTtl: integer('refresh_token_ttl'),
  signingAlgorithm: text('signing_algorithm'),
  signingKeyId: text('signing_key_id'),
  allowedScopes: text('allowed_scopes').array(),
  customClaims: jsonb('custom_claims'),
  dpopBoundAccessTokensRequired: boolean('dpop_bound_access_tokens_required').default(false),
  disabled: boolean('disabled').default(false),
  createdAt: timestamp('created_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }),
  policyVersion: integer('policy_version').default(1),
  metadata: jsonb('metadata'),
});

export const oauth_client_resource = pgTable(
  'oauth_client_resource',
  {
    id: uuid('id')
      .default(sql`pg_catalog.gen_random_uuid()`)
      .primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauth_client.clientId, { onDelete: 'cascade' }),
    resourceId: text('resource_id')
      .notNull()
      .references(() => oauth_resource.identifier, { onDelete: 'cascade' }),
    metadata: jsonb('metadata'),
    createdAt: timestamp('created_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('oauth_client_resource_clientId_resourceId_uidx').on(
      table.clientId,
      table.resourceId,
    ),
    index('oauth_client_resource_clientId_idx').on(table.clientId),
    index('oauth_client_resource_resourceId_idx').on(table.resourceId),
  ],
);

export const oauth_refresh_token = pgTable(
  'oauth_refresh_token',
  {
    id: uuid('id')
      .default(sql`pg_catalog.gen_random_uuid()`)
      .primaryKey(),
    token: text('token').notNull().unique(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauth_client.clientId, { onDelete: 'cascade' }),
    sessionId: uuid('session_id').references(() => auth_session.id, {
      onDelete: 'set null',
    }),
    userId: uuid('user_id')
      .notNull()
      .references(() => auth_user.id, { onDelete: 'cascade' }),
    referenceId: text('reference_id'),
    authorizationCodeId: text('authorization_code_id'),
    resources: text('resources').array(),
    requestedUserInfoClaims: text('requested_user_info_claims').array(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    revoked: timestamp('revoked', { withTimezone: true }),
    rotatedAt: timestamp('rotated_at', { withTimezone: true }),
    rotationReplayResponse: text('rotation_replay_response'),
    rotationReplayExpiresAt: timestamp('rotation_replay_expires_at', { withTimezone: true }),
    authTime: timestamp('auth_time', { withTimezone: true }),
    confirmation: jsonb('confirmation'),
    scopes: text('scopes').array().notNull(),
  },
  (table) => [
    index('oauth_refresh_token_clientId_idx').on(table.clientId),
    index('oauth_refresh_token_sessionId_idx').on(table.sessionId),
    index('oauth_refresh_token_userId_idx').on(table.userId),
    index('oauth_refresh_token_authorizationCodeId_idx').on(table.authorizationCodeId),
  ],
);

export const oauth_access_token = pgTable(
  'oauth_access_token',
  {
    id: uuid('id')
      .default(sql`pg_catalog.gen_random_uuid()`)
      .primaryKey(),
    token: text('token').notNull().unique(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauth_client.clientId, { onDelete: 'cascade' }),
    sessionId: uuid('session_id').references(() => auth_session.id, {
      onDelete: 'set null',
    }),
    userId: uuid('user_id').references(() => auth_user.id, {
      onDelete: 'cascade',
    }),
    referenceId: text('reference_id'),
    authorizationCodeId: text('authorization_code_id'),
    resources: text('resources').array(),
    requestedUserInfoClaims: text('requested_user_info_claims').array(),
    refreshId: uuid('refresh_id').references(() => oauth_refresh_token.id, {
      onDelete: 'cascade',
    }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    revoked: timestamp('revoked', { withTimezone: true }),
    confirmation: jsonb('confirmation'),
    scopes: text('scopes').array().notNull(),
  },
  (table) => [
    index('oauth_access_token_clientId_idx').on(table.clientId),
    index('oauth_access_token_sessionId_idx').on(table.sessionId),
    index('oauth_access_token_userId_idx').on(table.userId),
    index('oauth_access_token_authorizationCodeId_idx').on(table.authorizationCodeId),
    index('oauth_access_token_refreshId_idx').on(table.refreshId),
  ],
);

export const oauth_consent = pgTable(
  'oauth_consent',
  {
    id: uuid('id')
      .default(sql`pg_catalog.gen_random_uuid()`)
      .primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauth_client.clientId, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => auth_user.id, {
        onDelete: 'cascade',
      }),
    referenceId: text('reference_id'),
    resources: text('resources').array(),
    requestedUserInfoClaims: text('requested_user_info_claims').array(),
    scopes: text('scopes').array().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('oauth_consent_clientId_idx').on(table.clientId),
    index('oauth_consent_userId_idx').on(table.userId),
  ],
);

export const oauth_client_assertion = pgTable('oauth_client_assertion', {
  id: uuid('id')
    .default(sql`pg_catalog.gen_random_uuid()`)
    .primaryKey(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

export const auth_rate_limit = pgTable('auth_rate_limit', {
  id: uuid('id')
    .default(sql`pg_catalog.gen_random_uuid()`)
    .primaryKey(),
  key: text('key').notNull().unique(),
  count: integer('count').notNull(),
  lastRequest: bigint('last_request', { mode: 'number' }).notNull(),
});

export const auth_userRelations = relations(auth_user, ({ many }) => ({
  auth_sessions: many(auth_session),
  auth_accounts: many(auth_account),
  oauth_clients: many(oauth_client),
  oauth_refresh_tokens: many(oauth_refresh_token),
  oauth_access_tokens: many(oauth_access_token),
  oauth_consents: many(oauth_consent),
}));

export const auth_sessionRelations = relations(auth_session, ({ one, many }) => ({
  auth_user: one(auth_user, {
    fields: [auth_session.userId],
    references: [auth_user.id],
  }),
  oauth_refresh_tokens: many(oauth_refresh_token),
  oauth_access_tokens: many(oauth_access_token),
}));

export const auth_accountRelations = relations(auth_account, ({ one }) => ({
  auth_user: one(auth_user, {
    fields: [auth_account.userId],
    references: [auth_user.id],
  }),
}));

export const oauth_clientRelations = relations(oauth_client, ({ one, many }) => ({
  auth_user: one(auth_user, {
    fields: [oauth_client.userId],
    references: [auth_user.id],
  }),
  oauth_client_resources: many(oauth_client_resource),
  oauth_refresh_tokens: many(oauth_refresh_token),
  oauth_access_tokens: many(oauth_access_token),
  oauth_consents: many(oauth_consent),
}));

export const oauth_resourceRelations = relations(oauth_resource, ({ many }) => ({
  oauth_client_resources: many(oauth_client_resource),
}));

export const oauth_client_resourceRelations = relations(oauth_client_resource, ({ one }) => ({
  oauth_client: one(oauth_client, {
    fields: [oauth_client_resource.clientId],
    references: [oauth_client.clientId],
  }),
  oauth_resource: one(oauth_resource, {
    fields: [oauth_client_resource.resourceId],
    references: [oauth_resource.identifier],
  }),
}));

export const oauth_refresh_tokenRelations = relations(oauth_refresh_token, ({ one, many }) => ({
  oauth_client: one(oauth_client, {
    fields: [oauth_refresh_token.clientId],
    references: [oauth_client.clientId],
  }),
  auth_session: one(auth_session, {
    fields: [oauth_refresh_token.sessionId],
    references: [auth_session.id],
  }),
  auth_user: one(auth_user, {
    fields: [oauth_refresh_token.userId],
    references: [auth_user.id],
  }),
  oauth_access_tokens: many(oauth_access_token),
}));

export const oauth_access_tokenRelations = relations(oauth_access_token, ({ one }) => ({
  oauth_client: one(oauth_client, {
    fields: [oauth_access_token.clientId],
    references: [oauth_client.clientId],
  }),
  auth_session: one(auth_session, {
    fields: [oauth_access_token.sessionId],
    references: [auth_session.id],
  }),
  auth_user: one(auth_user, {
    fields: [oauth_access_token.userId],
    references: [auth_user.id],
  }),
  oauth_refresh_token: one(oauth_refresh_token, {
    fields: [oauth_access_token.refreshId],
    references: [oauth_refresh_token.id],
  }),
}));

export const oauth_consentRelations = relations(oauth_consent, ({ one }) => ({
  oauth_client: one(oauth_client, {
    fields: [oauth_consent.clientId],
    references: [oauth_client.clientId],
  }),
  auth_user: one(auth_user, {
    fields: [oauth_consent.userId],
    references: [auth_user.id],
  }),
}));
