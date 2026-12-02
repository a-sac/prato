import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import type { MessageKey } from '@/i18n';
import { leavePage } from '@/lib/location';
import type { AuthResult } from './api.ts';
import { afterAuth } from './continuation.ts';
import type { SignInError } from './errors.ts';

/** `url` resolved against this page, when it stays on this origin; else null. */
export function sameOrigin(url: string): string | null {
  try {
    const u = new URL(url, window.location.origin);
    if (u.origin !== window.location.origin) return null;
    // Dot-segment collapse can leave `//host` (protocol-relative) or a backslash in the path.
    if (u.pathname.startsWith('//') || u.pathname.includes('\\')) return null;
    return `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return null;
  }
}

interface Options {
  /** The form's own pathname: still there after a successful continuation means it was bounced. */
  path: string;
  /** Clears the secret fields after success. */
  onSuccess: () => void;
  /** Maps a failure to a form-level message key; null when the form showed a field error itself. */
  onError: (error: SignInError) => MessageKey | null;
}

/**
 * Shared submit flow of Entrar and Criar conta: pending lock, offline check, cache wipe after
 * success (a second person on the same phone never sees the first one's data), continuation, and
 * unlocking with a generic error when the guard bounced back to the same form.
 */
export function useAuthSubmit({ path, onSuccess, onError }: Options) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const [formError, setFormError] = useState<MessageKey | null>(null);

  function unlock() {
    pendingRef.current = false;
    setPending(false);
  }

  function fail(key: MessageKey) {
    unlock();
    setFormError(key);
  }

  async function run(request: () => Promise<AuthResult>) {
    if (!onlineManager.isOnline()) {
      setFormError('auth.errors.offline');
      return;
    }
    pendingRef.current = true;
    setPending(true);
    const res = await request();
    if (!res.ok) {
      unlock();
      const key = onError(res.error);
      if (key) setFormError(key);
      return;
    }
    queryClient.clear();
    router.clearCache();
    onSuccess();
    const next = afterAuth(router.state.location.searchStr);
    if (next.kind === 'server') {
      // 013a: the server continues the OAuth authorization; the form stays locked while the
      // page leaves. No continuation URL means the signed query was not honoured; the consent page
      // is ours, so a continuation to any other origin is refused.
      const target = res.redirect ? sameOrigin(res.redirect) : null;
      if (target) leavePage(target);
      else fail('auth.errors.generic');
      return;
    }
    try {
      await router.navigate({ href: next.href, replace: true });
    } catch {
      // Handled below: the location still shows the form.
    }
    // The guard bounced back (e.g. the session cookie was not stored): unlock the form.
    if (router.state.location.pathname === path) fail('auth.errors.generic');
  }

  /** Ignores a second submit while one is in flight; any thrown error becomes the generic one. */
  function submit(validateAndRun: () => Promise<void>) {
    if (pendingRef.current) return;
    validateAndRun().catch(() => {
      fail('auth.errors.generic');
    });
  }

  return { pending, formError, setFormError, run, submit };
}
