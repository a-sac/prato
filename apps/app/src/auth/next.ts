/**
 * Safe post-sign-in `next` target (spec 011b, AC1). Pure: a same-origin relative path that is not
 * an auth screen or a server path, or `null`. Callers fall back to `/hoje` and follow it only
 * through the router (`router.navigate({ href, replace: true })` / `redirect({ href })`).
 */
const BASE = 'https://prato.invalid';
const MAX = 1024;
const AUTH_SCREENS = ['/entrar', '/criar-conta'];
const SERVER_PREFIXES = ['/api', '/mcp', '/.well-known'];
// eslint-disable-next-line no-control-regex -- control characters are exactly what is rejected
const UNSAFE = /[\\\s\u0000-\u001f\u007f]/;

/** Decodes `%XX` byte escapes until stable (catches double encoding); `null` if it never settles. */
function decodeFully(path: string): string | null {
  let cur = path;
  for (let i = 0; i < 4; i++) {
    const next = cur.replace(/%([0-9a-f]{2})/gi, (_m, hex: string) =>
      String.fromCharCode(parseInt(hex, 16)),
    );
    if (next === cur) return cur;
    cur = next;
  }
  return null;
}

/** Lower-cased path with `.`/`..` resolved and empty segments dropped (`//api/` → `/api`). */
function normalise(path: string): string {
  const out: string[] = [];
  for (const s of path.split('/')) {
    if (s === '' || s === '.') continue;
    if (s === '..') out.pop();
    else out.push(s);
  }
  return `/${out.join('/')}`.toLowerCase();
}

// An encoded `/` or `\` (at any encoding depth) has no legitimate use in an app path, and decoding
// it can turn `..%2f` into a real parent step or `%2f%2f` into `//host`.
const ENCODED_SLASH = /%(?:25)*(?:2f|5c)/i;

/** `.`/`..` resolved, empty segments kept, so a `//` that survives resolution is visible. */
function resolveDots(path: string): string {
  const out: string[] = [];
  for (const s of path.split('/').slice(1)) {
    if (s === '.') continue;
    if (s === '..') out.pop();
    else out.push(s);
  }
  return `/${out.join('/')}`;
}

function blocked(pathname: string): boolean {
  if (ENCODED_SLASH.test(pathname)) return true;
  const decoded = decodeFully(pathname);
  if (decoded === null || UNSAFE.test(decoded)) return true;
  if (resolveDots(decoded.split(/[?#]/)[0] ?? '').includes('//')) return true;
  // An encoded `?` or `#` must not hide an auth or server path in front of it.
  const p = normalise(decoded.split(/[?#]/)[0] ?? '');
  return (
    AUTH_SCREENS.includes(p) || SERVER_PREFIXES.some((pre) => p === pre || p.startsWith(`${pre}/`))
  );
}

export function safeNext(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > MAX) return null;
  if (!raw.startsWith('/') || raw[1] === '/' || raw[1] === '\\' || UNSAFE.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw, BASE);
  } catch {
    return null;
  }
  if (url.origin !== BASE || blocked(url.pathname)) return null;
  const out = url.pathname + url.search + url.hash;
  // Dot segments can collapse into `//host` (`/.//x`), and encoding can grow past the limit.
  if (out.startsWith('//') || out.length > MAX) return null;
  return out;
}
