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

test('AC7 unknown api path is a JSON 404', async ({ request }) => {
  const res = await request.get('/api/nope');
  expect(res.status()).toBe(404);
  expect(res.headers()['content-type'] ?? '').toContain('application/json');
});
