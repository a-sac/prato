/**
 * Rough token estimate from a byte count (spec 015a, ADR-089). Prato never sees Anthropic's real
 * token counts, so a summary built on this is always marked `estimated`. The CI budget test
 * (ADR-014) calibrates the constant: its calibration test keeps it within 0.8x-1.5x of the
 * cl100k x 1.3 estimate on the brief samples and the tool definitions.
 */
export const USAGE_BYTES_PER_TOKEN = 2.5;

/** Usage rows older than this are deleted (the owner's own rows only). */
export const USAGE_RETENTION_DAYS = 90;

const DAY_MS = 86_400_000;

/** A non-negative integer; 0 for 0; monotone; subadditive up to one token. */
export function estimateTokensFromBytes(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  return Math.ceil(bytes / USAGE_BYTES_PER_TOKEN);
}

/** The instant before which a row is past the `days` window (pure: the caller reads the clock). */
export function usageCutoffMs(nowMs: number, days: number): number {
  return nowMs - days * DAY_MS;
}
