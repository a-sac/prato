import { createApp } from './app.js';

// Dev machines hold no database credentials (spec 010a): health reports `db: "unconfigured"`.
export default createApp({ commit: 'dev', db: null });
