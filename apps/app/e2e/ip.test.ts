import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { testIp } from './ip.ts';

const IP = /^10\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

describe('testIp (011c AC5)', () => {
  it('property: always 10.a.b.c with octets in 0-255, deterministic', () => {
    fc.assert(
      fc.property(fc.string(), fc.nat({ max: 10 }), (id, retry) => {
        const ip = testIp(id, retry);
        const m = IP.exec(ip);
        expect(m).not.toBeNull();
        for (const o of m?.slice(1) ?? []) expect(Number(o)).toBeLessThanOrEqual(255);
        expect(testIp(id, retry)).toBe(ip);
      }),
      { seed: 11 },
    );
  });

  it('property: a retry gets a new address', () => {
    fc.assert(
      fc.property(fc.string(), fc.nat({ max: 10 }), (id, retry) => {
        expect(testIp(id, retry + 1)).not.toBe(testIp(id, retry));
      }),
      { seed: 12 },
    );
  });

  it('different tests usually get different addresses', () => {
    const ips = new Set(Array.from({ length: 200 }, (_, i) => testIp(`test-${String(i)}`, 0)));
    expect(ips.size).toBeGreaterThan(195);
  });
});
