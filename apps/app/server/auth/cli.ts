/**
 * Entry point for the Better Auth CLI only (`pnpm --filter @prato/app auth:schema`): the same
 * options as production, over a mock database and synthetic config, so the generated schema
 * matches what `createAuth` expects. Never imported by the app.
 */
import { drizzle } from 'drizzle-orm/node-postgres';
import type { Db } from '../db/types.ts';
import { createAuth } from './auth.ts';

export const auth = createAuth(drizzle.mock() as unknown as Db, {
  environment: 'local',
  secret: 'x'.repeat(32),
  allowedEmails: ['a@example.com'],
  baseURL: 'http://localhost:5173',
  trustedOrigins: ['http://localhost:5173'],
});
