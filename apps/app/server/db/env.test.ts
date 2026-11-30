import { describe, expect, it } from 'vitest';
import { parseDbUrl } from './env.ts';

const base = 'postgresql://u:p@ep-x-pooler.eu-central-1.aws.neon.tech/app';

describe('parseDbUrl (AC1)', () => {
  it.each([undefined, '', '   ', 'not a url', 'mysql://u:p@h/db', 'https://h/db', 'postgres:'])(
    'is null for %j',
    (raw) => {
      expect(parseDbUrl(raw)).toBeNull();
    },
  );

  it.each(['require', 'disable', 'prefer', 'verify-ca'])(
    'rewrites sslmode=%s to verify-full',
    (m) => {
      const r = parseDbUrl(`${base}?sslmode=${m}&channel_binding=require`);
      const u = new URL(r?.url ?? '');
      expect(u.searchParams.getAll('sslmode')).toEqual(['verify-full']);
      expect(u.searchParams.get('channel_binding')).toBe('require');
    },
  );

  it('adds sslmode=verify-full when absent', () => {
    const r = parseDbUrl(base);
    expect(new URL(r?.url ?? '').searchParams.get('sslmode')).toBe('verify-full');
    expect(r?.hostname).toBe('ep-x-pooler.eu-central-1.aws.neon.tech');
  });

  it('accepts the postgres: scheme and lowercases the hostname', () => {
    const r = parseDbUrl('postgres://u:p@EP-Y.Example.COM:5432/db');
    expect(r?.hostname).toBe('ep-y.example.com');
    expect(r?.url.startsWith('postgres://u:p@')).toBe(true);
  });

  it('collapses duplicate sslmode parameters', () => {
    const r = parseDbUrl(`${base}?sslmode=disable&sslmode=require`);
    expect(new URL(r?.url ?? '').searchParams.getAll('sslmode')).toEqual(['verify-full']);
  });
});
