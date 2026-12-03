/**
 * Synthetic users for the e2e and dev auth harness (spec 011c). Public by design: these values only
 * ever reach an in-memory PGlite behind a loopback origin, and the build fails if the production
 * function bundle contains `SYNTHETIC_MARKER` (AC7). No imports, so Node scripts and the bundle can
 * both load this file.
 */
export const SYNTHETIC_MARKER = 'prato-synthetic-harness';

/** ≥ 32 chars; never a real secret. */
export const SYNTHETIC_SECRET = `${SYNTHETIC_MARKER}-not-a-secret-0000`;

export const USER_A = { name: 'Pessoa A', email: 'a@example.com', password: 'senha-e2e-A-0001' };
export const USER_B = { name: 'Pessoa B', email: 'b@example.com', password: 'senha-e2e-B-0002' };
/** Allowlisted but unregistered: 011d's sign-up journey. */
export const USER_C = { name: 'Pessoa C', email: 'c@example.com', password: 'senha-e2e-C-0003' };
/** Registered without a household (012c): D creates one in the UI and invites E. */
export const USER_D = { name: 'Pessoa D', email: 'd@example.com', password: 'senha-e2e-D-0004' };
export const USER_E = { name: 'Pessoa E', email: 'e@example.com', password: 'senha-e2e-E-0005' };
/** Registered and never in a household: guard, axe and invalid-link checks (012c). */
export const USER_F = { name: 'Pessoa F', email: 'f@example.com', password: 'senha-e2e-F-0006' };
/** Never allowlisted. */
export const NOT_ALLOWED = {
  name: 'Pessoa G',
  email: 'g@example.com',
  password: 'senha-e2e-G-0007',
};
