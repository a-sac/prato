import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { clearPendingInvite, sessionTokenStorage } from '@/household/invite-token';
import { endListSync } from '@/shopping/sync';
import { ENTRAR, markSignedOut } from './continuation.ts';

const WIPE_WAIT_MS = 1000;

/**
 * Sign-out (spec 011d AC7; shared by Eu and Criar casa since 012c AC6). One request at a time; on
 * success the Query cache, the router cache and any pending invite token are cleared before Entrar.
 */
export function useSignOut() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { auth } = router.options.context;
  const pendingRef = useRef(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function signOut() {
    pendingRef.current = true;
    setPending(true);
    setFailed(false);
    const res = await auth.signOut();
    if (!res.ok) {
      // The HttpOnly cookie cannot be cleared here: never fake a local sign-out.
      pendingRef.current = false;
      setPending(false);
      setFailed(true);
      return;
    }
    // The next person on this phone must never see this person's cached data or invite.
    markSignedOut();
    clearPendingInvite(sessionTokenStorage());
    // Nothing of this person's list stays queued or stored for the next person on this phone.
    endListSync(queryClient);
    // In-memory data first: a hung IndexedDB must never keep the previous person's screens alive.
    queryClient.clear();
    router.clearCache();
    await router.options.context.offline.wipeWithin(WIPE_WAIT_MS);
    await router.navigate({ to: ENTRAR, search: {}, replace: true });
    // The guard's `me` refetch can race the clear and add `?next=…`: the final URL is exactly
    // Entrar, so the next person never lands on this person's last screen.
    if (router.state.location.href !== ENTRAR) {
      await router.navigate({ to: ENTRAR, search: {}, replace: true });
    }
  }

  function onSignOut() {
    if (pendingRef.current) return;
    signOut().catch(() => {
      pendingRef.current = false;
      setPending(false);
      setFailed(true);
    });
  }

  return { pending, failed, onSignOut };
}
