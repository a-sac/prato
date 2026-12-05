import { vi } from 'vitest';
import type { ClaudeApi, Connection } from '@/claude/api';

/** Synthetic connections for component tests (shape of 013c's response, minus dropped fields). */
export const CONN_CLAUDE: Connection = {
  id: 'c-1',
  client: 'claude',
  since: '2026-11-03T10:00:00.000Z',
};
export const CONN_UNVERIFIED: Connection = {
  id: 'c-2',
  client: 'unverified',
  since: '2026-11-20T10:00:00.000Z',
};

/** Fake `ClaudeApi`; `list` returns a mutable copy that `revoke` shrinks, like the server. */
export function fakeClaude(initial: Connection[] = []) {
  let rows = structuredClone(initial);
  const list = vi.fn<ClaudeApi['list']>(() => Promise.resolve(structuredClone(rows)));
  const revoke = vi.fn<ClaudeApi['revoke']>((id) => {
    rows = id === undefined ? [] : rows.filter((r) => r.id !== id);
    return Promise.resolve({ ok: true });
  });
  return { list, revoke } satisfies ClaudeApi;
}
