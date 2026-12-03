import { createTestDb } from '../../db/test/pglite.ts';
import { connectMcp, seedMcpWorld, type McpWorld } from '../test/mcp-client.ts';
import type { BriefSample, ToolDefinition } from './tokens.ts';

/**
 * Live sources (spec 013b): the real `/mcp` route through the SDK v2 in-memory client with a token
 * from the scripted OAuth flow, on synthetic fixtures at their maximum sizes (60-character names,
 * an 80-character household). Never hand-copy definitions here.
 */
const NAME = 'Maria Joana Albuquerque Figueiredo de Vasconcelos e Sampaios';
const OTHER = 'João Pedro Magalhães Cavaleiro de Bettencourt e Albuquerques';
const HOUSEHOLD =
  'Casa da Quinta das Laranjeiras de Cima, Rua do Pinheiro Manso, Vila Nova de Gaia';
for (const [s, n] of [
  [NAME, 60],
  [OTHER, 60],
  [HOUSEHOLD, 80],
] as const) {
  if (Array.from(s).length !== n) throw new Error('fixture size');
}

/** Worst-case scripts for a token count (spec 013b N5): astral CJK, emoji, CJK and markup. */
const WORST_NAME = '𠮷'.repeat(60);
const WORST_OTHER = '😀'.repeat(60);
const WORST_HOUSEHOLD = '漢<'.repeat(40);
/** Worst case for entity escaping: every character becomes `&lt;` (spec 013b, byte caps). */
const MARKUP_NAME = '<'.repeat(60);
const MARKUP_HOUSEHOLD = '<'.repeat(80);

async function seedNames(names: [string, string, string]): Promise<{ w: McpWorld }> {
  const t = await createTestDb();
  const w = await seedMcpWorld(t.db, {}, async (ids) => {
    await t.query(`update person set display_name = '${names[0]}' where id = '${ids.personA}'`);
    await t.query(`update person set display_name = '${names[1]}' where id = '${ids.personB}'`);
    await t.query(`update household set name = '${names[2]}' where id = '${ids.h1}'`);
  });
  return { w };
}

let world: Promise<{ w: McpWorld }> | undefined;
let worstWorld: Promise<{ w: McpWorld }> | undefined;
let markupWorld: Promise<{ w: McpWorld }> | undefined;

function maxSizeWorld(): Promise<{ w: McpWorld }> {
  return (world ??= seedNames([NAME, OTHER, HOUSEHOLD]));
}

async function client(kind: 'max' | 'worst' | 'markup' = 'max') {
  const { w } = await (kind === 'worst'
    ? (worstWorld ??= seedNames([WORST_NAME, WORST_OTHER, WORST_HOUSEHOLD]))
    : kind === 'markup'
      ? (markupWorld ??= seedNames([MARKUP_NAME, MARKUP_NAME, MARKUP_HOUSEHOLD]))
      : maxSizeWorld());
  return connectMcp(w.h.app, w.tokens.a);
}

async function contextText(kind: 'max' | 'worst' | 'markup'): Promise<string> {
  const c = await client(kind);
  try {
    const res = await c.callTool({ name: 'context', arguments: {} });
    return res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  } finally {
    await c.close();
  }
}

export async function listToolDefinitions(): Promise<ToolDefinition[]> {
  const c = await client();
  try {
    const { tools } = await c.listTools();
    return tools.map((tool) => ({
      name: tool.name,
      ...(tool.title ? { title: tool.title } : {}),
      description: tool.description ?? '',
      inputSchema: { ...tool.inputSchema, properties: { ...tool.inputSchema.properties } },
      ...(tool.annotations ? { annotations: { ...tool.annotations } } : {}),
    }));
  } finally {
    await c.close();
  }
}

export async function briefSamples(): Promise<BriefSample[]> {
  const text = await contextText('max');
  if (!text.includes(NAME) || !text.includes(HOUSEHOLD)) throw new Error('fixture not applied');
  const worst = await contextText('worst');
  if (!worst.includes('𠮷') || !worst.includes('😀')) throw new Error('fixture not applied');
  const markup = await contextText('markup');
  if (!markup.includes('&lt;') || markup.includes('<')) throw new Error('fixture not applied');
  return [
    { label: 'context', text },
    { label: 'context.worst-case', text: worst },
    { label: 'context.worst-case-markup', text: markup },
  ];
}
