import { createContext } from 'react';

/** True once the user has navigated client-side at least once (not the first load). */
export const NavigatedContext = createContext(false);
