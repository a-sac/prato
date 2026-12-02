/**
 * Peer probe tables (012d): one person-scoped table per sharing category, plus a list-classified
 * one and a `self` one. Created by SQL outside `schema.ts` and added to a test registry.
 */
import { date, doublePrecision, pgTable, uuid } from 'drizzle-orm/pg-core';
import type { PeerCategory } from '../scope.ts';
import { PROD_REGISTRY } from '../scoped.ts';
import type { TestDb } from './pglite.ts';

function peerProbe<N extends string>(name: N) {
  return pgTable(name, {
    id: uuid('id').primaryKey().defaultRandom(),
    personId: uuid('person_id').notNull(),
    day: date('day').notNull(),
    value: doublePrecision('value').notNull(),
  });
}

export const PEER_PROBES = {
  peer_plan: { table: peerProbe('peer_plan'), category: 'plan' },
  peer_goals: { table: peerProbe('peer_goals'), category: 'goals' },
  peer_logs: { table: peerProbe('peer_logs'), category: 'logs' },
  peer_supplements: { table: peerProbe('peer_supplements'), category: 'supplements' },
  peer_training: { table: peerProbe('peer_training'), category: 'training' },
  peer_measurements: { table: peerProbe('peer_measurements'), category: 'measurements' },
  peer_estimate: {
    table: peerProbe('peer_estimate'),
    category: ['measurements', 'training'] as const,
  },
  peer_self: { table: peerProbe('peer_self'), category: 'self' },
} as const satisfies Record<string, { table: unknown; category: PeerCategory }>;

export type PeerProbeName = keyof typeof PEER_PROBES;
export const PEER_PROBE_NAMES = Object.keys(PEER_PROBES) as PeerProbeName[];

type ProbeTables = { readonly [K in PeerProbeName]: (typeof PEER_PROBES)[K]['table'] };
type ProbeCategories = { readonly [K in PeerProbeName]: (typeof PEER_PROBES)[K]['category'] };

const tables = Object.fromEntries(
  PEER_PROBE_NAMES.map((n) => [n, PEER_PROBES[n].table]),
) as ProbeTables;
const categories = Object.fromEntries(
  PEER_PROBE_NAMES.map((n) => [n, PEER_PROBES[n].category]),
) as ProbeCategories;

export const PEER_REGISTRY = {
  person: { ...PROD_REGISTRY.person, ...tables },
  shared: PROD_REGISTRY.shared,
  peer: { ...PROD_REGISTRY.peer, ...categories },
};

export async function createPeerProbeTables(t: TestDb): Promise<void> {
  for (const name of PEER_PROBE_NAMES) {
    await t.query(`create table ${name} (
      id uuid primary key default gen_random_uuid(),
      person_id uuid not null references person(id) on delete cascade,
      day date not null, value double precision not null)`);
  }
}

export async function truncatePeerProbes(t: TestDb): Promise<void> {
  for (const name of PEER_PROBE_NAMES) await t.query(`delete from ${name}`);
}
