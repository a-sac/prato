import type { ImportedSourceTable } from '@prato/domain';

/**
 * Replaced at build time by `scripts/vercel-output.ts` with the INSA table (server bundle only,
 * ADR-015). `null` in dev, tests and any build without a pinned raw file.
 */
export const insaTable: ImportedSourceTable | null = null;
