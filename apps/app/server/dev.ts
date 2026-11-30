import { createApp } from './app.js';

// Dev machines hold no database credentials (spec 010a): health reports `db: "unconfigured"`, and
// auth needs a database, so `/api/auth/*` answers 503 `auth_unconfigured` locally (spec 011).
export default createApp({ commit: 'dev', db: null, auth: null });
