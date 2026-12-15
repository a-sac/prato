/**
 * Spec 015c: the SDK adds `"$schema"` to every tool's `inputSchema` in `tools/list`: about 23 tokens
 * per tool and no information (a missing `$schema` means the same JSON Schema 2020-12 dialect). One
 * place strips it from the serialised response, so new tools inherit it.
 */

type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function withoutSchemaKey(schema: unknown): unknown {
  if (!isObject(schema) || !('$schema' in schema)) return schema;
  const rest = { ...schema };
  delete rest.$schema;
  return rest;
}

/** A `tools/list` JSON-RPC message with the top-level `$schema` removed from each tool's schemas. */
export function stripToolSchemaDialect(message: unknown): unknown {
  if (!isObject(message) || !isObject(message.result) || !Array.isArray(message.result.tools)) {
    return message;
  }
  const tools = message.result.tools.map((tool: unknown) => {
    if (!isObject(tool)) return tool;
    const out: Json = { ...tool };
    if ('inputSchema' in out) out.inputSchema = withoutSchemaKey(out.inputSchema);
    if ('outputSchema' in out) out.outputSchema = withoutSchemaKey(out.outputSchema);
    return out;
  });
  return { ...message, result: { ...message.result, tools } };
}
