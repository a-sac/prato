import { expect, test } from './fixtures.ts';

for (const path of ['/', '/api/health']) {
  test(`AC7 ${path} carries security headers`, async ({ request }) => {
    const res = await request.get(path);
    const csp = res.headers()['content-security-policy'] ?? '';
    expect(csp).not.toBe('');
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
    expect(res.headers()['x-content-type-options']).toBe('nosniff');
  });
}

test('AC7 health is ok JSON', async ({ request }) => {
  const res = await request.get('/api/health');
  expect(res.status()).toBe(200);
  const body = (await res.json()) as { status: string; commit?: string };
  expect(body.status).toBe('ok');
  const expected = process.env.E2E_EXPECT_COMMIT;
  if (expected) expect(body.commit).toBe(expected.slice(0, 7));
});

// Since 011a every non-public /api path requires a session, so an anonymous request to an
// unknown path gets the same JSON 401 as any protected route (no route enumeration). Both the
// local synthetic harness (011c) and previews configure auth, so it is exactly 401. The signed-in
// 404 is covered by the server contract tests.
test('AC7 unknown api path is a JSON 401 when signed out', async ({ request }) => {
  const res = await request.get('/api/nope');
  expect(res.status()).toBe(401);
  expect(res.headers()['content-type'] ?? '').toContain('application/json');
});
