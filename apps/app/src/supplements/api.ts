/**
 * Supplements adapter (spec 025g): the only place that knows `/api/me/supplements*` (025f). The
 * router context carries a `SupplementsApi`, so tests pass a fake. Parsers are strict and fail
 * closed: an item is accepted only if the domain's `validateSupplementSpec` accepts its spec.
 * Writes never carry a person id. Server text is never rendered; only issue codes and paths.
 */
import {
  REVIEW_CATEGORY_IDS,
  SENSITIVITIES,
  SENSITIVITY_LEVELS,
  SUPPLEMENT_SOURCES,
  validateSupplementSpec,
} from '@prato/domain';
import type {
  ReviewCategoryId,
  Sensitivity,
  SensitivityLevel,
  SupplementSource,
  SupplementSpec,
  TodayEntry,
} from '@prato/domain';

export const supplementsKey = ['me', 'supplements'] as const;
export const supplementsTodayKey = ['me', 'supplements', 'today'] as const;

/** General review notes (025i1): closed ids only; the copy lives in the i18n catalog. */
export interface ItemReview {
  categories: ReviewCategoryId[];
  conflicts: { sensitivity: Sensitivity; level: SensitivityLevel }[];
}

/** One item as the API returns it: the spec flattened, plus source, prescribed and stoppedOn. */
export interface SupplementItem {
  id: string;
  spec: SupplementSpec;
  source: SupplementSource;
  prescribed: boolean;
  stoppedOn: string | null;
  review: ItemReview;
}

export interface TodayView {
  date: string;
  entries: TodayEntry[];
}

export interface ApiIssue {
  code: string;
  path: string;
}

export type Failure = { status: number } | 'network';
export type ActionResult = { ok: true } | { ok: false; error: Failure; issues: ApiIssue[] };
/** `item: null`: the write succeeded (2xx) but the body could not be read; refetch the list. */
export type SaveResult =
  { ok: true; item: SupplementItem | null } | { ok: false; error: Failure; issues: ApiIssue[] };

export interface SupplementsApi {
  /** `GET /api/me/supplements`; throws on a network failure, a non-200 or a malformed body. */
  list(): Promise<SupplementItem[]>;
  /** `GET /api/me/supplements/today`; same failure rules. */
  today(): Promise<TodayView>;
  create(spec: SupplementSpec, source: SupplementSource): Promise<SaveResult>;
  update(
    id: string,
    spec: SupplementSpec,
    source: SupplementSource,
    stoppedOn: string | null,
  ): Promise<SaveResult>;
  remove(id: string): Promise<ActionResult>;
  /** `status: null` clears the day's log. */
  setLog(id: string, date: string, status: 'taken' | 'skipped' | null): Promise<ActionResult>;
}

export class SupplementsLoadError extends Error {
  override readonly name = 'SupplementsLoadError';
  readonly status: number | null;
  constructor(status: number | null = null) {
    super('supplements_unavailable');
    this.status = status;
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStatus = (v: unknown): v is 'taken' | 'skipped' => v === 'taken' || v === 'skipped';

function parseSpec(o: Obj): SupplementSpec {
  const { name, dose, timing, frequency, notes } = o;
  const r = validateSupplementSpec({
    name,
    ...(dose === undefined ? {} : { dose }),
    timing,
    frequency,
    ...(notes === undefined ? {} : { notes }),
  });
  if (!r.ok) throw new SupplementsLoadError();
  return r.value;
}

/**
 * Lenient on purpose: ids this bundle does not know (server content newer than the cached bundle)
 * are dropped, and a missing or malformed field is "no notes". Notes are advisory, never a reason
 * to refuse an item.
 */
function parseReview(raw: unknown): ItemReview {
  const out: ItemReview = { categories: [], conflicts: [] };
  if (!isObj(raw)) return out;
  if (Array.isArray(raw.categories)) {
    for (const c of raw.categories as unknown[]) {
      if (REVIEW_CATEGORY_IDS.includes(c as ReviewCategoryId))
        out.categories.push(c as ReviewCategoryId);
    }
  }
  if (Array.isArray(raw.conflicts)) {
    for (const c of raw.conflicts as unknown[]) {
      if (
        isObj(c) &&
        SENSITIVITIES.includes(c.sensitivity as Sensitivity) &&
        SENSITIVITY_LEVELS.includes(c.level as SensitivityLevel)
      ) {
        out.conflicts.push({
          sensitivity: c.sensitivity as Sensitivity,
          level: c.level as SensitivityLevel,
        });
      }
    }
  }
  return out;
}

/** Strict parser for one API item. Throws `SupplementsLoadError`. */
export function parseItem(raw: unknown): SupplementItem {
  if (!isObj(raw)) throw new SupplementsLoadError();
  const { id, source, prescribed, stoppedOn } = raw;
  if (
    typeof id !== 'string' ||
    typeof prescribed !== 'boolean' ||
    !SUPPLEMENT_SOURCES.includes(source as SupplementSource) ||
    (stoppedOn !== null && typeof stoppedOn !== 'string')
  ) {
    throw new SupplementsLoadError();
  }
  return {
    id,
    spec: parseSpec(raw),
    source: source as SupplementSource,
    prescribed,
    stoppedOn,
    review: parseReview(raw.review),
  };
}

export function parseList(body: unknown): SupplementItem[] {
  if (!isObj(body) || !Array.isArray(body.items)) throw new SupplementsLoadError();
  return (body.items as unknown[]).map(parseItem);
}

export function parseToday(body: unknown): TodayView {
  if (!isObj(body) || typeof body.date !== 'string' || !Array.isArray(body.entries)) {
    throw new SupplementsLoadError();
  }
  const entries = (body.entries as unknown[]).map((e): TodayEntry => {
    if (!isObj(e)) throw new SupplementsLoadError();
    const { id, source, group, status } = e;
    if (
      typeof id !== 'string' ||
      !SUPPLEMENT_SOURCES.includes(source as SupplementSource) ||
      (group !== 'due' && group !== 'conditional' && group !== 'asNeeded') ||
      (status !== null && !isStatus(status))
    ) {
      throw new SupplementsLoadError();
    }
    const spec = parseSpec({ ...e, frequency: { kind: 'daily' }, dose: e.dose ?? undefined });
    return {
      id,
      name: spec.name,
      dose: spec.dose ?? null,
      timing: spec.timing,
      source: source as SupplementSource,
      group,
      status,
    };
  });
  return { date: body.date, entries };
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export function createSupplementsApi(
  fetchImpl: FetchLike = (url, init) => fetch(url, init),
): SupplementsApi {
  async function send(method: string, path: string, body?: unknown): Promise<Response | 'network'> {
    try {
      return await fetchImpl(`/api/me/supplements${path}`, {
        method,
        credentials: 'same-origin',
        headers:
          body === undefined
            ? { accept: 'application/json' }
            : { accept: 'application/json', 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      return 'network';
    }
  }
  const json = async (res: Response): Promise<unknown> => {
    try {
      return (await res.json()) as unknown;
    } catch {
      return undefined;
    }
  };

  async function read<T>(path: string, parse: (b: unknown) => T): Promise<T> {
    const res = await send('GET', path);
    if (res === 'network') throw new SupplementsLoadError();
    if (res.status !== 200) {
      await res.text().catch(() => undefined);
      throw new SupplementsLoadError(res.status);
    }
    return parse(await json(res));
  }

  async function failure(res: Response): Promise<{ error: Failure; issues: ApiIssue[] }> {
    const body = await json(res);
    const issues: ApiIssue[] = [];
    if (res.status === 400 && isObj(body) && Array.isArray(body.issues)) {
      for (const i of body.issues as unknown[]) {
        if (isObj(i) && typeof i.code === 'string' && typeof i.path === 'string') {
          issues.push({ code: i.code, path: i.path });
        }
      }
    }
    return { error: { status: res.status }, issues };
  }

  async function save(method: string, path: string, body: unknown): Promise<SaveResult> {
    const res = await send(method, path, body);
    if (res === 'network') return { ok: false, error: 'network', issues: [] };
    if (!res.ok) return { ok: false, ...(await failure(res)) };
    // A 2xx means the server stored it: an unreadable body is "saved, item unknown", never a failure.
    try {
      const b = await json(res);
      if (!isObj(b)) throw new SupplementsLoadError();
      return { ok: true, item: parseItem(b.item) };
    } catch {
      return { ok: true, item: null };
    }
  }

  async function act(method: string, path: string, body?: unknown): Promise<ActionResult> {
    const res = await send(method, path, body);
    if (res === 'network') return { ok: false, error: 'network', issues: [] };
    if (!res.ok) return { ok: false, ...(await failure(res)) };
    await res.text().catch(() => undefined);
    return { ok: true };
  }

  const enc = encodeURIComponent;
  return {
    list: () => read('', parseList),
    today: () => read('/today', parseToday),
    create: (spec, source) => save('POST', '', { spec, source }),
    update: (id, spec, source, stoppedOn) =>
      save('PUT', `/${enc(id)}`, { spec, source, stoppedOn }),
    remove: (id) => act('DELETE', `/${enc(id)}`),
    setLog: (id, date, status) =>
      status === null
        ? act('DELETE', `/${enc(id)}/log/${enc(date)}`)
        : act('PUT', `/${enc(id)}/log/${enc(date)}`, { status }),
  };
}
