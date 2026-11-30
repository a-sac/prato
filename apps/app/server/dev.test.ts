import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { USER_A } from '../e2e/users.ts';

// Spec 011c AC6: `pnpm dev` serves the synthetic API on http://localhost:5173 and reads no env.
const ORIGIN = 'http://localhost:5173';

const { default: app } = await import('./dev.ts');

const signIn = (origin: string) =>
  app.request(`${ORIGIN}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, 'x-forwarded-for': '10.8.0.1' },
    body: JSON.stringify({ email: USER_A.email, password: USER_A.password }),
  });

describe('server/dev.ts (011c AC6)', () => {
  it('health reports db and auth ok', async () => {
    const res = await app.request(`${ORIGIN}/api/health`);
    expect(await res.json()).toMatchObject({ status: 'ok', db: 'ok', auth: 'ok' });
  });

  it('A signs in from http://localhost:5173', async () => {
    expect((await signIn(ORIGIN)).status).toBe(200);
  });

  it('a sign-in from http://127.0.0.1:5173 is 403', async () => {
    expect((await signIn('http://127.0.0.1:5173')).status).toBe(403);
  });

  it('Vite dev serves exactly that origin (strict port 5173)', async () => {
    const { default: config } = await import('../vite.config.ts');
    expect(config).toMatchObject({ server: { port: 5173, strictPort: true } });
  });

  it.each(['./dev.ts', './synthetic.ts'])('%s reads no env', (file) => {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8');
    expect(src).not.toContain('process.env');
    expect(src).not.toContain('import.meta.env');
  });
});
