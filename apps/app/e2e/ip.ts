/**
 * Per-test client IP for the local e2e harness (spec 011c, AC5). Pure: FNV-1a of the test id into
 * 24 bits, plus the retry count, so a retry starts with empty rate-limit buckets.
 */
export function testIp(testId: string, retry: number): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < testId.length; i++) {
    h ^= testId.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  const n = (h + retry) & 0xffffff;
  return `10.${String(n >>> 16)}.${String((n >>> 8) & 255)}.${String(n & 255)}`;
}
