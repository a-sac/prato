import { USER_A, USER_B, USER_C } from './users.ts';
import { EXTERNAL, expect, STATE, test } from './fixtures.ts';
import { testIp } from './ip.ts';

// Synthetic auth harness (spec 011c). Local only: previews run against real Neon and real env.
test.skip(EXTERNAL, 'synthetic harness only');

test('health reports db and auth ok', async ({ request }) => {
  const res = await request.get('/api/health');
  expect(await res.json()).toMatchObject({ status: 'ok', db: 'ok', auth: 'ok' });
});

for (const [key, self, others, otherKey] of [
  ['a', USER_A, [USER_B, USER_C], 'b'],
  ['b', USER_B, [USER_A, USER_C], 'a'],
] as const) {
  test.describe(`signed in as ${self.name}`, () => {
    test.use({ storageState: STATE[key] });

    test('/api/me returns that user only', async ({ page, context, playwright, baseURL }) => {
      const cookie = (await context.cookies()).find((c) => c.name.endsWith('session_token'));
      expect(cookie?.httpOnly).toBe(true);
      const res = await page.request.get('/api/me');
      expect(res.status()).toBe(200);
      const body = await res.text();
      expect(body).toContain(self.email);
      expect(body).toContain(self.name);
      for (const o of others) {
        expect(body).not.toContain(o.email);
        expect(body).not.toContain(o.name);
      }
      const { user } = JSON.parse(body) as { user: { id: string } };
      expect(user.id).not.toBe('');
      // The other signed-in user's id (C has no row, so only its email and name apply above).
      const other = await playwright.request.newContext({ storageState: STATE[otherKey] });
      const otherRes = await other.get(new URL('/api/me', baseURL).href);
      expect(otherRes.status()).toBe(200);
      const { user: otherUser } = (await otherRes.json()) as { user: { id: string } };
      await other.dispose();
      expect(otherUser.id).not.toBe('');
      expect(otherUser.id).not.toBe(user.id);
      expect(body).not.toContain(otherUser.id);
    });
  });
}

test('signed out, /api/me is 401', async ({ request }) => {
  expect((await request.get('/api/me')).status()).toBe(401);
});

test('rate limits stay on per client IP (AC5)', async ({ request, baseURL }, testInfo) => {
  const wrong = { email: USER_A.email, password: 'wrong-password-0000' };
  const headers = { origin: baseURL ?? '' };
  for (let i = 0; i < 5; i++) {
    const res = await request.post('/api/auth/sign-in/email', { headers, data: wrong });
    expect(res.status()).toBe(401);
  }
  const sixth = await request.post('/api/auth/sign-in/email', { headers, data: wrong });
  expect(sixth.status()).toBe(429);
  const other = testIp(`${testInfo.testId}-other`, testInfo.retry);
  const res = await request.post('/api/auth/sign-in/email', {
    headers: { ...headers, 'x-forwarded-for': other },
    data: wrong,
  });
  expect(res.status()).toBe(401);
});

test('a sign-in from another origin is 403', async ({ request }) => {
  const res = await request.post('/api/auth/sign-in/email', {
    headers: { origin: 'http://localhost:4173' },
    data: { email: USER_A.email, password: USER_A.password },
  });
  expect(res.status()).toBe(403);
});
