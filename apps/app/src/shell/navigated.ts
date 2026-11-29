import { createContext, useContext, useEffect } from 'react';
import type { RefObject } from 'react';

/**
 * `id` increments on every client-side navigation (0 on first load).
 * `handled` remembers the last id whose focus move already happened, so a
 * remount or re-render without a new navigation never steals focus.
 */
export interface NavigationState {
  id: number;
  handled: { current: number };
}

export const NavigatedContext = createContext<NavigationState>({ id: 0, handled: { current: 0 } });

/** Moves focus to `ref` once per actual client-side navigation. */
export function useFocusOnNavigation(ref: RefObject<HTMLElement | null>) {
  const { id, handled } = useContext(NavigatedContext);
  useEffect(() => {
    if (id > 0 && handled.current !== id) {
      handled.current = id;
      ref.current?.focus();
    }
  }, [id, handled, ref]);
}
