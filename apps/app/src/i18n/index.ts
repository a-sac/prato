import { ptPT } from './pt-PT.ts';

type Leaves<T, P extends string = ''> = {
  [K in keyof T & string]: T[K] extends string ? `${P}${K}` : Leaves<T[K], `${P}${K}.`>;
}[keyof T & string];

export type MessageKey = Leaves<typeof ptPT>;

export function interpolate(template: string, vars?: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_m, name: string) => {
    const v = vars?.[name];
    if (v === undefined) throw new Error(`Missing variable "${name}"`);
    return String(v);
  });
}

export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  let node: unknown = ptPT;
  for (const part of key.split('.')) {
    node = (node as Record<string, unknown> | undefined)?.[part];
  }
  if (typeof node !== 'string') throw new Error(`Missing message: ${key}`);
  return interpolate(node, vars);
}

export { ptPT };
