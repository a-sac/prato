/**
 * Lossless search-param serialization for the router (spec 013a). TanStack's default JSON-parses
 * values (`state=1e3` becomes `1000`) and writes a repeated key as one JSON array, and the router
 * rewrites the URL to its own serialization. Either change breaks Better Auth's signed OAuth query
 * (repeated `ba_param`, client-chosen `state`), so values stay strings and repeated keys repeat.
 * The app's own search params (`next`) are plain strings.
 */
export type Search = Record<string, string | string[]>;

/**
 * A prototype-less object, and `__proto__` is skipped: a crafted `?__proto__=x` can neither set
 * the object's prototype nor shadow `Object.prototype` members for later readers.
 */
export function parseSearch(searchStr: string): Search {
  const search = Object.create(null) as Search;
  for (const [key, value] of new URLSearchParams(searchStr)) {
    if (key === '__proto__') continue;
    const prev = search[key];
    if (prev === undefined) search[key] = value;
    else if (Array.isArray(prev)) prev.push(value);
    else search[key] = [prev, value];
  }
  return search;
}

export function stringifySearch(search: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    for (const v of Array.isArray(value) ? (value as unknown[]) : [value]) {
      const param = toParam(v);
      if (param !== undefined) params.append(key, param);
    }
  }
  const str = params.toString();
  return str ? `?${str}` : '';
}

/** Strings as they are; other primitives via `String`; objects (unused by the app) as JSON. */
function toParam(v: unknown): string | undefined {
  if (v === undefined) return undefined;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'bigint') return String(v);
  return JSON.stringify(v);
}
