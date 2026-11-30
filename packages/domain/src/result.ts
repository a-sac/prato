/** A validation problem: a stable code, a path into the input and numeric params only (never user text). */
export interface Issue<C extends string = string> {
  readonly code: C;
  readonly path: string;
  readonly params?: Readonly<Record<string, number>>;
}

export type Result<T, E = string, C extends string = string> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E; readonly issues?: readonly Issue<C>[] };
