/** Test helpers: read and edit plain JSON documents by path (`a.b[0].c`). */
export type Doc = Record<string, unknown>;
type Key = string | number;

const keys = (path: string): Key[] =>
  path
    .split(/\.|\[|\]/)
    .filter((k) => k !== '')
    .map((k) => (/^\d+$/.test(k) ? Number(k) : k));

const step = (o: unknown, k: Key): unknown => (o as Record<Key, unknown>)[k];

export const at = (d: Doc, path: string): unknown => keys(path).reduce<unknown>(step, d);

function parent(d: Doc, path: string): [Record<Key, unknown>, Key] {
  const ks = keys(path);
  const last = ks.pop() ?? '';
  return [ks.reduce<unknown>(step, d) as Record<Key, unknown>, last];
}

export function set(d: Doc, path: string, v: unknown): Doc {
  const [o, k] = parent(d, path);
  o[k] = v;
  return d;
}

export function del(d: Doc, path: string): Doc {
  const [o, k] = parent(d, path);
  // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- fixture editing by path
  delete o[k];
  return d;
}

export function push(d: Doc, path: string, ...items: unknown[]): Doc {
  (at(d, path) as unknown[]).push(...items);
  return d;
}

/** Deep copy of plain data that keeps NaN and ±Infinity (unlike JSON). */
export function copy<T>(v: T): T {
  if (Array.isArray(v)) return v.map(copy) as T;
  if (v && typeof v === 'object')
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copy(x)])) as T;
  return v;
}
