import { fileURLToPath } from 'node:url';
import { createSyntheticApi } from './synthetic.ts';

// `pnpm dev` runs offline on the synthetic API (spec 011c, AC6): a fresh in-memory PGlite with the
// synthetic users from `e2e/users.ts` (A and B share a household; D, E, F registered without one). Reads no env; never deployed.
export default await createSyntheticApi({
  origin: 'http://localhost:5173',
  migrationsFolder: fileURLToPath(new URL('./db/migrations', import.meta.url)),
});
