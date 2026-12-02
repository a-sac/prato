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

let world: Promise<{ w: McpWorld }> | undefined;

function maxSizeWorld(): Promise<{ w: McpWorld }> {
  world ??= (async () => {
    const t = await createTestDb();
    const w = await seedMcpWorld(t.db, {}, async (ids) => {
      await t.query(`update person set display_name = '${NAME}' where id = '${ids.personA}'`);
      await t.query(`update person set display_name = '${OTHER}' where id = '${ids.personB}'`);
      await t.query(`update household set name = '${HOUSEHOLD}' where id = '${ids.h1}'`);
    });
    return { w };
  })();
  return world;
}

async function client() {
  const { w } = await maxSizeWorld();
  return connectMcp(w.h.app, w.tokens.a);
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
  const c = await client();
  try {
    const res = await c.callTool({ name: 'context', arguments: {} });
    const text = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    if (!text.includes(NAME) || !text.includes(HOUSEHOLD)) throw new Error('fixture not applied');
    return [{ label: 'context', text }];
  } finally {
    await c.close();
  }
}
