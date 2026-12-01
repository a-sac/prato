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
