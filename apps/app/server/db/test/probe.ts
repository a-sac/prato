/**
 * Probe tables for the scopedDb property suite (012). Created by SQL outside `schema.ts` and added
 * to a test registry, so the suite exercises every predicate shape on both scopes.
 */
import { boolean, integer, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { PROD_REGISTRY } from '../scoped.ts';
import type { TestDb } from './pglite.ts';

export const probePersonItem = pgTable('probe_person_item', {
  id: uuid('id').primaryKey().defaultRandom(),
  personId: uuid('person_id').notNull(),
  label: text('label').notNull(),
  qty: integer('qty').notNull(),
  flag: boolean('flag'),
});

export const probeHouseholdItem = pgTable('probe_household_item', {
  id: uuid('id').primaryKey().defaultRandom(),
  householdId: uuid('household_id').notNull(),
  label: text('label').notNull(),
  qty: integer('qty').notNull(),
  flag: boolean('flag'),
});

export const TEST_REGISTRY = {
  person: { ...PROD_REGISTRY.person, probe_person_item: probePersonItem },
  shared: { ...PROD_REGISTRY.shared, probe_household_item: probeHouseholdItem },
  peer: PROD_REGISTRY.peer,
};

export async function createProbeTables(t: TestDb): Promise<void> {
  await t.query(`create table probe_person_item (
    id uuid primary key default gen_random_uuid(),
    person_id uuid not null references person(id) on delete cascade,
    label text not null, qty integer not null, flag boolean)`);
  await t.query(`create table probe_household_item (
    id uuid primary key default gen_random_uuid(),
    household_id uuid not null references household(id) on delete cascade,
    label text not null, qty integer not null, flag boolean)`);
}

export async function truncateProbes(t: TestDb): Promise<void> {
  await t.query('delete from probe_person_item');
  await t.query('delete from probe_household_item');
}
