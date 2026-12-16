/**
 * Receipt adapter (spec 062e): the only place that knows `POST /api/prices/receipt` and its undo
 * (062c). The only request that carries receipt content: ticked item labels, prices and a store id.
 * Errors carry a status and code only: server text is never rendered.
 */
export interface ReceiptPointInput {
  key: string;
  packSize?: number;
  loose?: boolean;
  label: string;
  priceCents: number;
  confidence: 'high' | 'medium' | 'low';
  confirm?: boolean;
}

export interface FilledLabel {
  storeProductId: string;
  label: string;
}

export type ReceiptError =
  | 'network'
  | {
      status: number;
      code?: string | undefined;
      /** `PRICE_JUMP`: index of the point and the price it differs from. */
      index?: number | undefined;
      previousCents?: number | undefined;
    };

export type RecordReceiptResult =
  | { ok: true; pointIds: string[]; filledLabels: FilledLabel[] }
  | { ok: false; error: ReceiptError };

export type UndoReceiptResult = { ok: true } | { ok: false; error: ReceiptError };

export interface ReceiptApi {
  /** `POST /api/prices/receipt`. Never throws. */
  record: (input: {
    storeId: string;
    observedOn: string;
    points: ReceiptPointInput[];
  }) => Promise<RecordReceiptResult>;
  /** `POST /api/prices/receipt/undo`. Never throws. */
  undo: (input: { pointIds: string[]; filledLabels: FilledLabel[] }) => Promise<UndoReceiptResult>;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

function parseRecorded(body: unknown): { pointIds: string[]; filledLabels: FilledLabel[] } | null {
  if (!isRecord(body) || !Array.isArray(body.pointIds) || !Array.isArray(body.filledLabels)) {
    return null;
  }
  const pointIds = body.pointIds as unknown[];
  if (!pointIds.every((p): p is string => typeof p === 'string')) return null;
  const filledLabels: FilledLabel[] = [];
  for (const f of body.filledLabels as unknown[]) {
    if (!isRecord(f) || typeof f.storeProductId !== 'string' || typeof f.label !== 'string') {
      return null;
    }
    filledLabels.push({ storeProductId: f.storeProductId, label: f.label });
  }
  return { pointIds, filledLabels };
}

export function createReceiptApi(
  fetchImpl: FetchLike = (url, init) => fetch(url, init),
): ReceiptApi {
  async function post(
    url: string,
    body: unknown,
  ): Promise<{ status: number; body: unknown } | null> {
    try {
      const res = await fetchImpl(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return { status: res.status, body: await res.json().catch(() => undefined) };
    } catch {
      return null;
    }
  }
  const failure = (r: { status: number; body: unknown }): { ok: false; error: ReceiptError } => {
    const b = isRecord(r.body) ? r.body : {};
    const prev = isRecord(b.previous) ? b.previous.priceCents : undefined;
    return {
      ok: false,
      error: {
        status: r.status,
        code: typeof b.code === 'string' ? b.code : undefined,
        index: typeof b.index === 'number' ? b.index : undefined,
        previousCents: typeof prev === 'number' ? prev : undefined,
      },
    };
  };
  return {
    record: async (input) => {
      const r = await post('/api/prices/receipt', input);
      if (!r) return { ok: false, error: 'network' };
      const parsed = r.status === 201 ? parseRecorded(r.body) : null;
      if (parsed) return { ok: true, ...parsed };
      return failure(r);
    },
    undo: async (input) => {
      const r = await post('/api/prices/receipt/undo', input);
      if (!r) return { ok: false, error: 'network' };
      return r.status === 204 ? { ok: true } : failure(r);
    },
  };
}
