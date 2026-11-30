import { readdirSync, readFileSync } from 'node:fs';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  checkAppendOnly,
  lintMigrationSql,
  parseNameStatus,
  type FileChange,
  type JournalEntry,
  type LintCode,
} from './check-migrations.ts';

const SEED = 20261130;
const RUNS = { seed: SEED, numRuns: 200 };
const migrationsDir = new URL('../server/db/migrations/', import.meta.url);
const codes = (sql: string): LintCode[] => lintMigrationSql(sql).map((i) => i.code);

describe('lintMigrationSql (AC5)', () => {
  it('the committed migrations lint clean', () => {
    const files = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql'));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      expect({
        f,
        issues: lintMigrationSql(readFileSync(new URL(f, migrationsDir), 'utf8')),
      }).toEqual({ f, issues: [] });
    }
  });

  it.each<[string, LintCode]>([
    ['DROP TABLE "a"', 'drop'],
    ['ALTER TABLE "a" DROP COLUMN "b"', 'drop'],
    ['drop index "a_idx"', 'drop'],
    ['ALTER TABLE "a" RENAME COLUMN "b" TO "c"', 'rename'],
    ['ALTER TABLE "a" RENAME TO "z"', 'rename'],
    ['ALTER TABLE "a" ALTER COLUMN "b" SET DATA TYPE integer', 'alterType'],
    ['alter table a alter column b type bigint', 'alterType'],
    ['ALTER TABLE "a" ALTER COLUMN "b" SET NOT NULL', 'setNotNull'],
    ['UPDATE "a" SET "b" = 1', 'dataRewrite'],
    ['DELETE FROM "a"', 'dataRewrite'],
    ['TRUNCATE "a"', 'dataRewrite'],
    ['ALTER TABLE "a" ADD COLUMN "b" text NOT NULL', 'notNullNoDefault'],
    ['ALTER TABLE a ADD b text NOT NULL', 'notNullNoDefault'],
    ['ALTER TABLE "a" ADD CONSTRAINT "a_b_check" CHECK ("b" > 0)', 'constraintOnExisting'],
  ])('flags %s as %s', (sql, code) => {
    expect(codes(`CREATE TABLE "other" ("id" uuid);\n${sql};`)).toEqual([code]);
  });

  it.each([
    'ALTER TABLE "a" ADD COLUMN "b" text',
    `ALTER TABLE "a" ADD COLUMN "b" text DEFAULT 'x' NOT NULL`,
    `CREATE TABLE "a" ("id" uuid PRIMARY KEY, "n" text DEFAULT 'drop table x; -- update' NOT NULL)`,
    'CREATE TABLE "a" ("id" uuid);\nALTER TABLE "a" ADD CONSTRAINT "f" FOREIGN KEY ("id") REFERENCES "public"."b"("id") ON DELETE cascade ON UPDATE no action',
    'CREATE TABLE "update" ("drop" text, "rename" text, "type" text)',
    'CREATE INDEX "a_idx" ON "a" USING btree ("b")',
    `CREATE TABLE "a" ("s" text DEFAULT $$it's DROP$$)`,
    '/* outer /* DROP TABLE x; */ still a comment */ CREATE TABLE "a" ("id" uuid)',
  ])('does not flag expand-only DDL: %s', (sql) => {
    expect(codes(sql)).toEqual([]);
  });

  it('reports one issue per offending statement, with its index', () => {
    expect(
      lintMigrationSql('CREATE TABLE "a" ("id" uuid);\nDROP TABLE "b";\nUPDATE "c" SET x = 1'),
    ).toEqual([
      { code: 'drop', statement: 1 },
      { code: 'dataRewrite', statement: 2 },
    ]);
  });

  it('matches table names case-insensitively unless quoted', () => {
    expect(
      codes('create table Foo (id uuid); alter table FOO add constraint c check (id is not null)'),
    ).toEqual([]);
    expect(
      codes('CREATE TABLE "Foo" (id uuid); ALTER TABLE foo ADD CONSTRAINT c CHECK (true)'),
    ).toEqual(['constraintOnExisting']);
  });
});

// ---------- property tests ----------

const ident = fc.oneof(
  fc.stringMatching(/^[a-z][a-z0-9_]{0,12}$/),
  fc.constantFrom('drop', 'update', 'delete', 'rename', 'type', 'truncate', 'not', 'null'),
);
const q = (s: string) => `"${s}"`;
const literal = fc.string({ maxLength: 20 }).map((s) => `'${s.replaceAll("'", "''")}'`);
const colType = fc.constantFrom('text', 'integer', 'uuid', 'boolean', 'timestamp with time zone');
const colDef = fc
  .record({
    name: ident,
    type: colType,
    def: fc.option(literal, { nil: undefined }),
    nn: fc.boolean(),
  })
  .map(
    ({ name, type, def, nn }) =>
      `${q(name)} ${type}${def ? ` DEFAULT ${def}` : ''}${nn ? ' NOT NULL' : ''}`,
  );

/** Create-only DDL: new tables, indexes, nullable/defaulted columns, FKs on tables created here. */
const cleanDdl = fc
  .uniqueArray(
    ident.map((s) => `n_${s}`),
    { minLength: 1, maxLength: 4 },
  )
  .chain((tables) => {
    const table = fc.constantFrom(...tables);
    const create = tables.map((t) =>
      fc
        .array(colDef, { minLength: 1, maxLength: 4 })
        .map(
          (cols) =>
            `CREATE TABLE ${q(t)} (\n\t"id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),\n\t${cols.join(',\n\t')}\n)`,
        ),
    );
    const extra = fc.oneof(
      fc
        .tuple(ident, table, ident)
        .map(([i, t, c]) => `CREATE INDEX ${q(i)} ON ${q(t)} USING btree (${q(c)})`),
      fc
        .tuple(table, ident, colType, fc.option(literal, { nil: undefined }))
        .map(
          ([t, c, ty, d]) =>
            `ALTER TABLE ${q(t)} ADD COLUMN ${q(c)} ${ty}${d ? ` DEFAULT ${d} NOT NULL` : ''}`,
        ),
      fc
        .tuple(table, ident, table)
        .map(
          ([t, c, r]) =>
            `ALTER TABLE ${q(t)} ADD CONSTRAINT ${q(c)} FOREIGN KEY ("id") REFERENCES "public".${q(r)}("id") ON DELETE cascade ON UPDATE no action`,
        ),
    );
    return fc.tuple(fc.tuple(...create), fc.array(extra, { maxLength: 4 }));
  })
  .map(([creates, extras]) => [...creates, ...extras]);

const join = (stmts: string[]) => stmts.map((s) => `${s};`).join('\n--> statement-breakpoint\n');

const forbidden: Record<LintCode, string[]> = {
  drop: ['DROP TABLE "legacy"', 'ALTER TABLE "legacy" DROP COLUMN "c"'],
  rename: ['ALTER TABLE "legacy" RENAME COLUMN "a" TO "b"'],
  alterType: ['ALTER TABLE "legacy" ALTER COLUMN "a" SET DATA TYPE integer'],
  setNotNull: ['ALTER TABLE "legacy" ALTER COLUMN "a" SET NOT NULL'],
  dataRewrite: ['UPDATE "legacy" SET "a" = 1', 'DELETE FROM "legacy"', 'TRUNCATE "legacy"'],
  notNullNoDefault: ['ALTER TABLE "legacy" ADD COLUMN "a" text NOT NULL'],
  constraintOnExisting: ['ALTER TABLE "Legacy" ADD CONSTRAINT "c" CHECK ("a" > 0)'],
};
const forbiddenStmt = fc
  .constantFrom(...(Object.keys(forbidden) as LintCode[]))
  .chain((code) => fc.tuple(fc.constant(code), fc.constantFrom(...forbidden[code])));

/** Randomises letter case outside double-quoted identifiers. */
const randomCase = (s: string) =>
  fc.array(fc.boolean(), { minLength: s.length, maxLength: s.length }).map((flips) => {
    let quoted = false;
    return Array.from({ length: s.length }, (_, i) => s.charAt(i))
      .map((ch, i) => {
        if (ch === '"') quoted = !quoted;
        return quoted || !flips[i]
          ? ch
          : ch === ch.toLowerCase()
            ? ch.toUpperCase()
            : ch.toLowerCase();
      })
      .join('');
  });

describe('lintMigrationSql properties', () => {
  it('L1: create-only DDL lints clean', () => {
    fc.assert(
      fc.property(cleanDdl, (stmts) => {
        expect(codes(join(stmts))).toEqual([]);
      }),
      RUNS,
    );
  });

  it('L2: one injected forbidden statement yields exactly its code once', () => {
    fc.assert(
      fc.property(
        cleanDdl,
        forbiddenStmt.chain(([code, s]) => fc.tuple(fc.constant(code), randomCase(s))),
        fc.nat(),
        (stmts, [code, bad], pos) => {
          const at = pos % (stmts.length + 1);
          const all = [...stmts.slice(0, at), bad, ...stmts.slice(at)];
          expect(lintMigrationSql(join(all))).toEqual([{ code, statement: at }]);
        },
      ),
      RUNS,
    );
  });

  it('L3: forbidden statements inside comments yield nothing', () => {
    fc.assert(
      fc.property(cleanDdl, forbiddenStmt, fc.boolean(), fc.nat(), (stmts, [, bad], line, pos) => {
        const comment = line ? `-- ${bad};\n` : `/* ${bad}; */`;
        const sql = join(stmts);
        const at = pos % (sql.length + 1);
        // Insert at a statement boundary so the comment never splits a token.
        const cut = sql.lastIndexOf('\n', at);
        const where = cut < 0 ? 0 : cut + 1;
        expect(codes(`${sql.slice(0, where)}${comment}${sql.slice(where)}`)).toEqual([]);
      }),
      RUNS,
    );
  });
});

// ---------- append-only ----------

const DIR = 'apps/app/server/db/migrations';
const pad = (i: number) => String(i).padStart(4, '0');
const entry = (idx: number, when: number): JournalEntry => ({
  idx,
  when,
  tag: `${pad(idx)}_m${String(idx)}`,
  version: '7',
  breakpoints: true,
});
const sqlPath = (e: JournalEntry) => `${DIR}/${e.tag}.sql`;
const snapPath = (e: JournalEntry) => `${DIR}/meta/${pad(e.idx)}_snapshot.json`;
const journalPath = `${DIR}/meta/_journal.json`;

const journalArb = (min: number) =>
  fc.array(fc.integer({ min: 1, max: 1_000_000 }), { minLength: min, maxLength: 6 }).map((gaps) => {
    let when = 1_700_000_000_000;
    return gaps.map((g, i) => entry(i, (when += g)));
  });

const appended = (base: JournalEntry[], k: number, gaps: number[]): JournalEntry[] => {
  let when = base.at(-1)?.when ?? 1_700_000_000_000;
  return [
    ...base,
    ...Array.from({ length: k }, (_, j) => entry(base.length + j, (when += gaps[j] ?? 1))),
  ];
};
const additions = (head: JournalEntry[], from: number): FileChange[] =>
  head.slice(from).flatMap((e) => [
    { status: 'A', path: sqlPath(e) },
    { status: 'A', path: snapPath(e) },
  ]);

describe('checkAppendOnly (AC6)', () => {
  it('A1: appending later migrations passes', () => {
    fc.assert(
      fc.property(
        journalArb(0),
        fc.integer({ min: 0, max: 3 }),
        fc.array(fc.integer({ min: 1, max: 1000 }), { minLength: 3, maxLength: 3 }),
        (base, k, gaps) => {
          const head = appended(base, k, gaps);
          const changes = [
            ...additions(head, base.length),
            ...(k > 0 ? [{ status: base.length ? 'M' : 'A', path: journalPath }] : []),
          ];
          expect(checkAppendOnly(changes, base.length ? base : null, head)).toEqual([]);
        },
      ),
      RUNS,
    );
  });

  it('A1: M/D on an existing migration or snapshot is modified/deleted', () => {
    fc.assert(
      fc.property(
        journalArb(1),
        fc.array(fc.tuple(fc.constantFrom('M', 'D', '-'), fc.boolean()), {
          minLength: 6,
          maxLength: 6,
        }),
        (base, edits) => {
          const changes: FileChange[] = [];
          const expected: { code: string; file: string }[] = [];
          base.forEach((e, i) => {
            const [status, snapshot] = edits[i] ?? ['-', false];
            if (status === '-') return;
            const path = snapshot ? snapPath(e) : sqlPath(e);
            changes.push({ status, path });
            expected.push({ code: status === 'M' ? 'modified' : 'deleted', file: path });
          });
          expect(checkAppendOnly(changes, base, base)).toEqual(expected);
        },
      ),
      RUNS,
    );
  });

  it('A1: a new migration not later than every base migration is outOfOrder', () => {
    fc.assert(
      fc.property(journalArb(1), fc.nat(), (base, pick) => {
        const earlier = base[pick % base.length]?.when ?? 0;
        const late = { ...entry(base.length, earlier), tag: `${pad(base.length)}_late` };
        const head = [...base, late];
        expect(checkAppendOnly(additions(head, base.length), base, head)).toEqual([
          { code: 'outOfOrder', file: late.tag },
        ]);
      }),
      RUNS,
    );
  });

  it('A1: a new migration whose index is not greater is outOfOrder', () => {
    const base = [entry(0, 1), entry(1, 2)];
    const dup = { ...entry(1, 3), tag: '0001_dup' };
    expect(checkAppendOnly([], base, [...base, dup])).toEqual([
      { code: 'outOfOrder', file: '0001_dup' },
    ]);
  });

  it('journalRewritten when the head journal is not a prefix-extension of the base', () => {
    fc.assert(
      fc.property(
        journalArb(1),
        fc.nat(),
        fc.constantFrom('drop', 'edit', 'swap'),
        (base, pick, how) => {
          const i = pick % base.length;
          const head = base.flatMap((e, j) => {
            if (j !== i) return [{ ...e }];
            if (how === 'drop') return [];
            return [how === 'edit' ? { ...e, tag: `${e.tag}_x` } : { ...e, when: e.when - 1 }];
          });
          expect(checkAppendOnly([], base, head)).toContainEqual({
            code: 'journalRewritten',
            file: 'meta/_journal.json',
          });
        },
      ),
      RUNS,
    );
  });

  it('journalRewritten when the journal disappears', () => {
    const base = [entry(0, 1)];
    expect(checkAppendOnly([{ status: 'D', path: journalPath }], base, null)).toEqual([
      { code: 'journalRewritten', file: 'meta/_journal.json' },
    ]);
  });

  it('a rename of an existing migration is a delete of the old path', () => {
    const first = entry(0, 1);
    expect(
      checkAppendOnly(
        [{ status: 'R100', path: sqlPath(first), newPath: `${DIR}/x.sql` }],
        [first],
        [first],
      ),
    ).toEqual([{ code: 'deleted', file: sqlPath(first) }]);
  });
});

describe('parseNameStatus', () => {
  it('parses git diff --name-status output', () => {
    expect(
      parseNameStatus(
        `A\t${DIR}/0001_a.sql\nM\t${DIR}/meta/_journal.json\nR087\t${DIR}/a.sql\t${DIR}/b.sql\n`,
      ),
    ).toEqual([
      { status: 'A', path: `${DIR}/0001_a.sql` },
      { status: 'M', path: `${DIR}/meta/_journal.json` },
      { status: 'R087', path: `${DIR}/a.sql`, newPath: `${DIR}/b.sql` },
    ]);
  });
});
