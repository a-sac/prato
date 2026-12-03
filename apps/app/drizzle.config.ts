import { defineConfig } from 'drizzle-kit';

// Generate/check only. No credentials and no environment: migrations reach Neon only from the
// guarded Vercel build step (spec 010a), never from a developer machine or CI.
export default defineConfig({
  dialect: 'postgresql',
  schema: './server/db/schema.ts',
  out: './server/db/migrations',
});
