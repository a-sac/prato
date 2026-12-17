import { bodyLimit } from 'hono/body-limit';
/** JSON request bodies for app routes: an empty body is `{}`, malformed JSON is `INVALID_BODY`. */
export const INVALID_BODY = Symbol('invalid_body');

export async function readJsonBody(req: Request): Promise<unknown> {
  const text = await req.text();
  if (text.trim() === '') return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return INVALID_BODY;
  }
}

/** The JSON object body, or null when it is not valid JSON or not an object. */
export async function readJsonObject(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const v: unknown = JSON.parse(await req.text());
    if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
      return v as Record<string, unknown>;
    }
  } catch {
    // falls through
  }
  return null;
}

/** Body size cap answering 413 `PAYLOAD_TOO_LARGE`. */
export function jsonBodyLimit(maxSize: number) {
  return bodyLimit({
    maxSize,
    onError: (c) => {
      c.header('cache-control', 'no-store');
      return c.json({ code: 'PAYLOAD_TOO_LARGE' }, 413);
    },
  });
}
