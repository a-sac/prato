import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { USER_A, USER_B } from './users.ts';
import { expect, STATE, test } from './fixtures.ts';

// Signs A and B in on the synthetic API (spec 011c, AC4). Local only: no setup project with
// E2E_BASE_URL. Goes through the AC5 fixture, so it has its own client IP.
for (const [key, user] of [
  ['a', USER_A],
  ['b', USER_B],
] as const) {
  test(`sign in ${user.name}`, async ({ request, baseURL }) => {
    const res = await request.post('/api/auth/sign-in/email', {
      headers: { origin: baseURL ?? '' },
      data: { email: user.email, password: user.password },
    });
    expect(res.status()).toBe(200);
    mkdirSync(dirname(STATE[key]), { recursive: true });
    await request.storageState({ path: STATE[key] });
  });
}
