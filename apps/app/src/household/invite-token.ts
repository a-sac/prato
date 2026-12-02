/**
 * The pending invite token (spec 012c, AC4–AC8, ADR-063). It travels only fragment →
 * `sessionStorage['prato.invite']` → the accept request body: never a URL, `next`, the Query cache,
 * a log or an error message. Storage access never throws (private modes can refuse it).
 */
export const INVITE_STORAGE_KEY = 'prato.invite';

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

export type TokenStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The tab's `sessionStorage`, or null when the browser refuses it. */
export function sessionTokenStorage(): TokenStorage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * Stores the fragment's token when it has the token shape; otherwise removes any stored one, so a
 * broken link never resurrects an older token.
 */
export function captureInviteToken(hash: string, storage: TokenStorage | null): void {
  const bare = hash.startsWith('#') ? hash.slice(1) : hash;
  try {
    if (TOKEN_SHAPE.test(bare)) storage?.setItem(INVITE_STORAGE_KEY, bare);
    else storage?.removeItem(INVITE_STORAGE_KEY);
  } catch {
    // Nothing stored: the accept screen shows the invalid-link copy.
  }
}

/** The stored token, or null when absent, malformed or unreadable. */
export function pendingInvite(storage: TokenStorage | null): string | null {
  try {
    const v = storage?.getItem(INVITE_STORAGE_KEY) ?? null;
    return v !== null && TOKEN_SHAPE.test(v) ? v : null;
  } catch {
    return null;
  }
}

export function clearPendingInvite(storage: TokenStorage | null): void {
  try {
    storage?.removeItem(INVITE_STORAGE_KEY);
  } catch {
    // Unreadable storage holds nothing we could leak.
  }
}
