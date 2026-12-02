/**
 * Peer probe tables (012d): one person-scoped table per sharing category, plus a list-classified
 * one and a `self` one. Created by SQL outside `schema.ts` and added to a test registry. Every
 * probe has a `household`-tagged `kind` (the trend discriminator) and a `self`-tagged `secret`
 * that must never reach the other member.
 */
import type { DietCategory, Facet } from '@prato/domain';
import { date, doublePrecision, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import type { PeerCategory, PeerSeries, PeerSpec } from '../scope.ts';
import { PROD_REGISTRY } from '../scoped.ts';
import type { TestDb } from './pglite.ts';

function peerProbe<N extends string>(name: N) {
  return pgTable(name, {
    id: uuid('id').primaryKey().defaultRandom(),
    personId: uuid('person_id').notNull(),
    day: date('day').notNull(),
    value: doublePrecision('value').notNull(),
    kind: text('kind').notNull(),
    secret: text('secret').notNull(),
  });
}
type Probe = ReturnType<typeof peerProbe>;

const FACET_OF: Record<DietCategory, Facet> = {
  plan: 'plan',
  goals: 'goals',
  logs: 'logs',
  measurements: 'measurements',
  supplements: 'supplements',
  training: 'training',
};

/** The measurement series every measurements probe declares, plus one with a non-date column. */
const SERIES = {
  weight: { date: 'day', value: 'value', by: ['kind'] },
  bad_date: { date: 'kind', value: 'value' },
} as const satisfies Record<string, PeerSeries<Probe>>;

function single(category: DietCategory): PeerSpec<Probe> {
  const f = FACET_OF[category];
  return {
    category,
    facets: {
      id: 'household',
      personId: 'household',
      day: f,
      value: f,
      kind: 'household',
      secret: 'self',
    },
    ...(category === 'measurements' ? { series: SERIES } : {}),
    // A mandatory row predicate: negative plan values stand for drafts (never readable).
    ...(category === 'plan' ? { rows: (c, o) => o.gte(c.value, 0) } : {}),
    // Measurement rows of kind `z` stand for excluded rows (never in a select or a trend).
    ...(category === 'measurements' ? { rows: (c, o) => o.ne(c.kind, 'z') } : {}),
  };
}

export const PEER_PROBES = {
  peer_plan: { table: peerProbe('peer_plan'), category: 'plan', spec: single('plan') },
  peer_goals: { table: peerProbe('peer_goals'), category: 'goals', spec: single('goals') },
  peer_logs: { table: peerProbe('peer_logs'), category: 'logs', spec: single('logs') },
  peer_supplements: {
    table: peerProbe('peer_supplements'),
    category: 'supplements',
    spec: single('supplements'),
  },
  peer_training: {
    table: peerProbe('peer_training'),
    category: 'training',
    spec: single('training'),
  },
  peer_measurements: {
    table: peerProbe('peer_measurements'),
    category: 'measurements',
    spec: single('measurements'),
  },
  peer_estimate: {
    table: peerProbe('peer_estimate'),
    category: ['measurements', 'training'] as const,
    spec: {
      category: ['measurements', 'training'],
      facets: {
        id: 'household',
        personId: 'household',
        day: 'training',
        value: 'measurements',
        kind: 'household',
        secret: 'self',
      },
      series: SERIES,
    },
  },
  peer_self: { table: peerProbe('peer_self'), category: 'self', spec: 'self' },
} as const satisfies Record<
  string,
  { table: Probe; category: PeerCategory; spec: PeerSpec<Probe> }
>;

export type PeerProbeName = keyof typeof PEER_PROBES;
export const PEER_PROBE_NAMES = Object.keys(PEER_PROBES) as PeerProbeName[];

type ProbeTables = { readonly [K in PeerProbeName]: (typeof PEER_PROBES)[K]['table'] };
type ProbeSpecs = Readonly<Record<PeerProbeName, PeerSpec<Probe>>>;

const tables = Object.fromEntries(
  PEER_PROBE_NAMES.map((n) => [n, PEER_PROBES[n].table]),
) as ProbeTables;
const specs = Object.fromEntries(
  PEER_PROBE_NAMES.map((n) => [n, PEER_PROBES[n].spec]),
) as ProbeSpecs;

export const PEER_REGISTRY = {
  person: { ...PROD_REGISTRY.person, ...tables },
  shared: PROD_REGISTRY.shared,
  peer: { ...PROD_REGISTRY.peer, ...specs },
};

export async function createPeerProbeTables(t: TestDb): Promise<void> {
  for (const name of PEER_PROBE_NAMES) {
    await t.query(`create table ${name} (
      id uuid primary key default gen_random_uuid(),
      person_id uuid not null references person(id) on delete cascade,
      day date not null, value double precision not null,
      kind text not null default 'a', secret text not null default 'hidden')`);
  }
}

export async function truncatePeerProbes(t: TestDb): Promise<void> {
  for (const name of PEER_PROBE_NAMES) await t.query(`delete from ${name}`);
}
