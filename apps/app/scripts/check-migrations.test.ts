import { spawnSync, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  checkAppendOnly,
  checkJournalFiles,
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
    ['CREATE UNIQUE INDEX "a_b_key" ON "a" ("b")', 'constraintOnExisting'],
    // Procedural bodies are invisible to the rules, so anything outside the allowlist is rejected.
    ['DO $$ BEGIN DROP TABLE "nutrition_profile"; END $$', 'unsupported'],
    ["DO $x$ BEGIN UPDATE person SET role = 'x'; END $x$", 'unsupported'],
    [`DO 'BEGIN EXECUTE ''TRUNCATE person''; END'`, 'unsupported'],
    [
      'CREATE OR REPLACE FUNCTION f() RETURNS void AS $$ DELETE FROM person $$ LANGUAGE sql',
      'unsupported',
    ],
    ['CREATE PROCEDURE p() LANGUAGE sql AS $$ SELECT 1 $$', 'unsupported'],
    ['CREATE TRIGGER t AFTER INSERT ON "a" FOR EACH ROW EXECUTE FUNCTION f()', 'unsupported'],
    ['SELECT f()', 'unsupported'],
    ['CALL p()', 'unsupported'],
    [`EXECUTE 'x'`, 'unsupported'],
    ['INSERT INTO "a" VALUES (1)', 'unsupported'],
    ['ALTER TABLE "a" ADD COLUMN "b" text, ALTER COLUMN "c" SET DEFAULT 1', 'unsupported'],
    ['CREATE SCHEMA "s" CREATE TABLE "t" ("id" uuid)', 'unsupported'],
    ['CREATE SCHEMA s', 'unsupported'],
    ['CREATE SCHEMA IF NOT EXISTS "s"', 'unsupported'],
    ['CREATE TABLE s.t (id uuid)', 'unsupported'],
    ['CREATE TABLE "s"."t" (id uuid)', 'unsupported'],
    ['CREATE TABLE db.public.t (id uuid)', 'unsupported'],
    ['CREATE INDEX i ON s.t (a)', 'unsupported'],
    ['ALTER TABLE s.t ADD COLUMN b text', 'unsupported'],
    // Non-ASCII dollar-quote tags are masked like ASCII ones, so nothing hides inside them.
    ['DO $ação$ BEGIN DROP TABLE person; END $ação$', 'unsupported'],
    // Unpaired or malformed dollar tags fail closed.
    ['CREATE TABLE a3 (x text DEFAULT $ação$ drop)', 'unsupported'],
    ['CREATE TABLE a3 (x text DEFAULT $a$ x $b$)', 'unsupported'],
    ['CREATE TABLE a3 (x text DEFAULT $a-b$ x $a-b$)', 'unsupported'],
    ['CREATE TABLE a3 (x text DEFAULT $ lone)', 'unsupported'],
    // CREATE TABLE … AS and SELECT INTO run a query: function calls or copies of person data.
    ['CREATE TABLE t AS SELECT pg_terminate_backend(1)', 'unsupported'],
    ['CREATE TABLE "t" AS SELECT * FROM "person"', 'unsupported'],
    ['create table if not exists t as (select 1)', 'unsupported'],
    ['CREATE TABLE t ("a") AS WITH x AS (SELECT 1) SELECT * FROM x', 'unsupported'],
    ['CREATE TABLE t AS VALUES (1)', 'unsupported'],
    ['CREATE TABLE t AS TABLE "person"', 'unsupported'],
    ['CREATE TABLE t AS EXECUTE p', 'unsupported'],
    ['CREATE UNLOGGED TABLE t AS SELECT 1 WITH NO DATA', 'unsupported'],
    ['SELECT * INTO t FROM "person"', 'unsupported'],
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
    'CREATE TABLE "a" ("id" uuid);\nCREATE UNIQUE INDEX "a_id_key" ON "a" USING btree ("id")',
    `CREATE TYPE "mood" AS ENUM ('ok', 'drop')`,
    `ALTER TYPE "mood" ADD VALUE 'meh'`,
    `COMMENT ON TABLE "a" IS 'drop'`,
    'ALTER TABLE "a" ADD COLUMN "b" text, ADD COLUMN "c" integer',
    'CREATE TABLE "a" ("x" integer, "y" integer GENERATED ALWAYS AS ("x" * 2) STORED)',
    'CREATE TABLE "a" ("id" integer GENERATED BY DEFAULT AS IDENTITY, "n" integer DEFAULT CAST(0 AS integer))',
    'CREATE TABLE "as" ("as" text)',
  ])('does not flag expand-only DDL: %s', (sql) => {
    expect(codes(sql)).toEqual([]);
  });

  it('flags each of the review probes (procedural bodies, function calls)', () => {
    expect(codes('DO $$ BEGIN DROP TABLE "nutrition_profile"; END $$;')).toEqual(['unsupported']);
    expect(
      codes(
        'CREATE FUNCTION f() RETURNS void AS $$ DELETE FROM person $$ LANGUAGE sql; SELECT f();',
      ),
    ).toEqual(['unsupported', 'unsupported']);
    expect(codes(`DO 'BEGIN EXECUTE ''TRUNCATE person''; END';`)).toEqual(['unsupported']);
  });

  it('reports one issue per offending statement, with its index', () => {
    expect(
      lintMigrationSql('CREATE TABLE "a" ("id" uuid);\nDROP TABLE "b";\nUPDATE "c" SET x = 1'),
    ).toEqual([
      { code: 'drop', statement: 1 },
      { code: 'dataRewrite', statement: 2 },
    ]);
  });

  it('masks non-ASCII dollar-quoted bodies instead of reading inside them', () => {
    expect(codes('CREATE TABLE a (x text DEFAULT $ação$ DROP; DELETE FROM p $ação$)')).toEqual([]);
    expect(codes('DROP TABLE p; SELECT $é$x$é$')).toEqual(['drop', 'unsupported']);
    expect(codes('CREATE TABLE a (x text DEFAULT $1)')).toEqual([]);
    expect(codes('CREATE TABLE a$b (x text)')).toEqual([]);
  });

  it('keeps schema-qualified identities when matching created tables', () => {
    const bypass =
      'CREATE SCHEMA s; CREATE TABLE s.person (a int); ALTER TABLE public.person ADD CONSTRAINT x UNIQUE (a);';
    expect(codes(bypass)).toEqual(['unsupported', 'unsupported', 'constraintOnExisting']);
    const add = 'ADD CONSTRAINT x CHECK (a > 0)';
    for (const [create, alter] of [
      ['CREATE TABLE person (a int)', `ALTER TABLE public.person ${add}`],
      ['CREATE TABLE public.person (a int)', `ALTER TABLE person ${add}`],
      ['CREATE TABLE "public"."person" (a int)', `ALTER TABLE "person" ${add}`],
      ['CREATE TABLE PUBLIC . Person (a int)', `ALTER TABLE "public"."person" ${add}`],
    ] as const) {
      expect(codes(`${create}; ${alter}`)).toEqual([]);
    }
    expect(codes(`CREATE TABLE "Person" (a int); ALTER TABLE public.person ${add}`)).toEqual([
      'constraintOnExisting',
    ]);
    expect(codes(`CREATE TABLE a (b int); ALTER TABLE s.a ADD COLUMN b int`)).toEqual([
      'unsupported',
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
  constraintOnExisting: [
    'ALTER TABLE "Legacy" ADD CONSTRAINT "c" CHECK ("a" > 0)',
    'CREATE UNIQUE INDEX "c" ON "Legacy" ("a")',
  ],
  unsupported: [
    'DO $$ BEGIN DROP TABLE "legacy"; END $$',
    'SELECT f()',
    'CREATE TABLE "copy" AS SELECT * FROM "legacy"',
  ],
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

  it('L4: forbidden statements inside procedural bodies are unsupported', () => {
    // Nesting a `$$` body inside another `$$` body would close it early, so wrap only plain SQL.
    const nonProcedural = forbiddenStmt.filter(([code]) => code !== 'unsupported');
    const wrap = fc.constantFrom(
      (b: string) => `DO $$ BEGIN ${b}; END $$`,
      (b: string) => `DO $body$ BEGIN ${b}; END $body$`,
      (b: string) => `DO 'BEGIN EXECUTE ''${b.replaceAll("'", "''''")}''; END'`,
      (b: string) => `CREATE OR REPLACE FUNCTION f() RETURNS void AS $$ ${b} $$ LANGUAGE sql`,
    );
    fc.assert(
      fc.property(cleanDdl, nonProcedural, wrap, fc.nat(), (stmts, [, bad], w, pos) => {
        const at = pos % (stmts.length + 1);
        const all = [...stmts.slice(0, at), w(bad), ...stmts.slice(at)];
        expect(lintMigrationSql(join(all))).toEqual([{ code: 'unsupported', statement: at }]);
      }),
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

describe('checkJournalFiles (AC6)', () => {
  const e0 = entry(0, 1);

  it('lints exactly the journal tags when every .sql is referenced', () => {
    const e1 = entry(1, 2);
    expect(checkJournalFiles([e0, e1], [`${e1.tag}.sql`, `${e0.tag}.sql`])).toEqual({
      issues: [],
      lint: [`${e0.tag}.sql`, `${e1.tag}.sql`],
    });
  });

  it.each(['x/0001_add', '../x', '/etc/x', '0001_a/../../x', '0001_A', '0001-add', ''])(
    'rejects tag %j as badTag and does not lint it',
    (tag) => {
      const bad = { ...entry(1, 2), tag };
      expect(checkJournalFiles([e0, bad], [`${e0.tag}.sql`])).toEqual({
        issues: [{ code: 'badTag', file: 'meta/_journal.json entry 1' }],
        lint: [`${e0.tag}.sql`],
      });
    },
  );

  it('flags .sql files the journal does not reference, nested or not', () => {
    expect(
      checkJournalFiles([e0], [`${e0.tag}.sql`, 'x/0001_add.sql', '0001_extra.sql']).issues,
    ).toEqual([
      { code: 'orphan', file: '0001_extra.sql' },
      { code: 'orphan', file: 'x/0001_add.sql' },
    ]);
  });

  it('every .sql is an orphan when there is no journal', () => {
    expect(checkJournalFiles(null, ['0000_a.sql'])).toEqual({
      issues: [{ code: 'orphan', file: '0000_a.sql' }],
      lint: [],
    });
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

// ---------- CLI (AC7) ----------

const script = fileURLToPath(new URL('./check-migrations.ts', import.meta.url));
const MIG = 'server/db/migrations';
const BASE_SQL = 'CREATE TABLE "secret_table" ("id" uuid PRIMARY KEY);\n';

describe('check-migrations CLI', () => {
  let dir = '';
  const gitIn = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.test',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
  const write = (path: string, text: string) => {
    mkdirSync(joinPath(dir, path, '..'), { recursive: true });
    writeFileSync(joinPath(dir, path), text);
  };
  const journal = (entries: JournalEntry[]) => JSON.stringify({ version: '7', entries });
  const commit = (msg: string) => {
    gitIn('add', '-A');
    gitIn('commit', '-q', '--allow-empty', '-m', msg);
  };
  const run = () => {
    const r = spawnSync(process.execPath, [script, '--base', 'base'], {
      cwd: dir,
      encoding: 'utf8',
    });
    return { status: r.status, out: `${r.stdout}${r.stderr}` };
  };
  /** Base commit holds migration 0000 (with a journal unless `baseJournal` is given). */
  const setup = (baseJournal: string | null = journal([entry(0, 1000)])) => {
    dir = mkdtempSync(joinPath(tmpdir(), 'check-migrations-'));
    gitIn('init', '-q');
    write(`${MIG}/0000_m0.sql`, BASE_SQL);
    write(`${MIG}/meta/0000_snapshot.json`, '{}');
    if (baseJournal !== null) write(`${MIG}/meta/_journal.json`, baseJournal);
    commit('base');
    gitIn('tag', 'base');
  };
  const cleanup = () => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  };

  it('passes when a later migration is appended', () => {
    try {
      setup();
      write(`${MIG}/0001_m1.sql`, 'ALTER TABLE "secret_table" ADD COLUMN "x" text;\n');
      write(`${MIG}/meta/_journal.json`, journal([entry(0, 1000), entry(1, 2000)]));
      commit('head');
      const r = run();
      expect(r.status).toBe(0);
      expect(r.out).toMatch(/^check-migrations: ok \(2 files, base [0-9a-f]{7}\)\n$/);
    } finally {
      cleanup();
    }
  });

  it('fails on an edited migration and prints only codes and file names', () => {
    try {
      setup();
      write(`${MIG}/0000_m0.sql`, `${BASE_SQL}DROP TABLE "secret_table";\n`);
      commit('head');
      const r = run();
      expect(r.status).toBe(1);
      expect(r.out).toContain(`modified\t${MIG}/0000_m0.sql`);
      expect(r.out).toContain(`drop\t${MIG}/0000_m0.sql`);
      expect(r.out).not.toMatch(/secret_table|CREATE|DROP/);
    } finally {
      cleanup();
    }
  });

  it('fails on an out-of-order migration', () => {
    try {
      setup();
      write(`${MIG}/0001_late.sql`, 'CREATE TABLE "t" ("id" uuid);\n');
      write(
        `${MIG}/meta/_journal.json`,
        journal([entry(0, 1000), { ...entry(1, 500), tag: '0001_late' }]),
      );
      commit('head');
      const r = run();
      expect(r.status).toBe(1);
      expect(r.out).toContain('outOfOrder\t0001_late');
    } finally {
      cleanup();
    }
  });

  it('fails on a nested journal tag whose file the lint would otherwise skip', () => {
    try {
      setup();
      write(`${MIG}/x/0001_add.sql`, 'DROP TABLE "secret_table" CASCADE;\n');
      write(
        `${MIG}/meta/_journal.json`,
        journal([entry(0, 1000), { ...entry(1, 2000), tag: 'x/0001_add' }]),
      );
      commit('head');
      const r = run();
      expect(r.status).toBe(1);
      expect(r.out).toContain('badTag\tmeta/_journal.json entry 1');
      expect(r.out).toContain('orphan\tx/0001_add.sql');
      expect(r.out).not.toMatch(/secret_table|DROP/);
    } finally {
      cleanup();
    }
  });

  it('fails on a journal tag that escapes the migrations folder', () => {
    try {
      setup();
      write('server/db/x.sql', 'DROP TABLE "secret_table" CASCADE;\n');
      write(
        `${MIG}/meta/_journal.json`,
        journal([entry(0, 1000), { ...entry(1, 2000), tag: '../x' }]),
      );
      commit('head');
      const r = run();
      expect(r.status).toBe(1);
      expect(r.out).toContain('badTag\tmeta/_journal.json entry 1');
    } finally {
      cleanup();
    }
  });

  it('fails on a .sql file no journal entry references', () => {
    try {
      setup();
      write(`${MIG}/0001_extra.sql`, 'CREATE TABLE "t" ("id" uuid);\n');
      commit('head');
      const r = run();
      expect(r.status).toBe(1);
      expect(r.out).toContain('orphan\t0001_extra.sql');
    } finally {
      cleanup();
    }
  });

  it('fails closed when a journal tag has no file', () => {
    try {
      setup();
      write(`${MIG}/meta/_journal.json`, journal([entry(0, 1000), entry(1, 2000)]));
      commit('head');
      expect(run().status).toBe(2);
    } finally {
      cleanup();
    }
  });

  it('treats a journal absent at the base as no base journal', () => {
    try {
      setup(null);
      write(`${MIG}/meta/_journal.json`, journal([entry(0, 1000)]));
      commit('head');
      expect(run().status).toBe(0);
    } finally {
      cleanup();
    }
  });

  it('fails closed on a malformed base journal', () => {
    try {
      setup('{ not json');
      write(`${MIG}/meta/_journal.json`, journal([entry(0, 1000)]));
      commit('head');
      const r = run();
      expect(r.status).toBe(2);
      expect(r.out).toContain('check-migrations: could not read migration state');
    } finally {
      cleanup();
    }
  });

  it('fails closed on an unknown base ref', () => {
    try {
      setup();
      const r = spawnSync(process.execPath, [script, '--base', 'nope'], {
        cwd: dir,
        encoding: 'utf8',
      });
      expect(r.status).toBe(2);
    } finally {
      cleanup();
    }
  });
});

// ---------- 011a AC7: constraints on columns added fresh in the same file ----------

describe('lintMigrationSql: fresh nullable columns (011a AC7)', () => {
  const add = 'ALTER TABLE "person" ADD COLUMN "user_id" uuid';
  const fk =
    'ALTER TABLE "person" ADD CONSTRAINT "person_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."auth_user"("id") ON DELETE restrict ON UPDATE no action';
  const uq = 'ALTER TABLE "person" ADD CONSTRAINT "person_user_id_key" UNIQUE("user_id")';

  it('accepts UNIQUE and FOREIGN KEY on a column added nullable earlier in the file', () => {
    expect(codes(join([add, fk, uq]))).toEqual([]);
    expect(
      codes('alter table person add user_id uuid; alter table PERSON add unique (user_id)'),
    ).toEqual([]);
    expect(
      codes(
        'ALTER TABLE person ADD COLUMN a uuid, ADD COLUMN b uuid; ALTER TABLE person ADD CONSTRAINT k UNIQUE (a, b)',
      ),
    ).toEqual([]);
    expect(codes(`${add} NULL; ${uq}`)).toEqual([]);
    expect(
      codes(`ALTER TABLE "person" ADD COLUMN "user_id" varchar(10) COLLATE "C"; ${uq}`),
    ).toEqual([]);
  });

  it.each([
    [
      'the column has a default',
      `ALTER TABLE "person" ADD COLUMN "user_id" uuid DEFAULT gen_random_uuid(); ${uq}`,
    ],
    [
      'the column is NOT NULL with a default',
      `ALTER TABLE "person" ADD COLUMN "user_id" text DEFAULT 'x' NOT NULL; ${uq}`,
    ],
    [
      'the column is generated',
      `ALTER TABLE "person" ADD COLUMN "user_id" integer GENERATED ALWAYS AS (1) STORED; ${uq}`,
    ],
    [
      'the column is an identity',
      `ALTER TABLE "person" ADD COLUMN "user_id" integer GENERATED BY DEFAULT AS IDENTITY; ${uq}`,
    ],
    [
      'the column has an inline constraint',
      `ALTER TABLE "person" ADD COLUMN "user_id" uuid REFERENCES "x"("id"); ${uq}`,
    ],
    [
      'the column is added IF NOT EXISTS',
      `ALTER TABLE "person" ADD COLUMN IF NOT EXISTS "user_id" uuid; ${uq}`,
    ],
    ['the constraint comes first', `${uq}; ${add}`],
    ['the column was added in an earlier file', uq],
    [
      'the column list mixes fresh and old columns',
      `${add}; ALTER TABLE "person" ADD CONSTRAINT "k" UNIQUE ("user_id", "role")`,
    ],
    [
      'the column was added to another table',
      `ALTER TABLE "other" ADD COLUMN "user_id" uuid; ${uq}`,
    ],
    [
      'the statement has two clauses',
      `${add}; ALTER TABLE "person" ADD CONSTRAINT "k" UNIQUE ("user_id"), ADD COLUMN "z" text`,
    ],
    [
      'the constraint is a CHECK',
      `${add}; ALTER TABLE "person" ADD CONSTRAINT "k" CHECK ("user_id" IS NOT NULL)`,
    ],
    [
      'the constraint is a PRIMARY KEY',
      `${add}; ALTER TABLE "person" ADD CONSTRAINT "k" PRIMARY KEY ("user_id")`,
    ],
    [
      'the constraint is an EXCLUDE',
      `${add}; ALTER TABLE "person" ADD CONSTRAINT "k" EXCLUDE USING gist ("user_id" WITH =)`,
    ],
    [
      'the unique constraint treats NULLs as equal',
      `${add}; ALTER TABLE "person" ADD CONSTRAINT "k" UNIQUE NULLS NOT DISTINCT ("user_id")`,
    ],
    ['the index is a unique index', `${add}; CREATE UNIQUE INDEX "k" ON "person" ("user_id")`],
    [
      'a quoted name hides a fake ADD COLUMN',
      `ALTER TABLE "person" ADD COLUMN "q, ADD COLUMN user_id uuid," int; ${uq}`,
    ],
  ])('still flags constraintOnExisting when %s', (_why, sql) => {
    expect(codes(sql).filter((c) => c === 'constraintOnExisting')).toHaveLength(1);
  });

  it('L6: a fresh nullable column plus UNIQUE/FK on a random existing table lints clean', () => {
    fc.assert(
      fc.property(
        ident.map((s) => `t_${s}`),
        ident.map((s) => `c_${s}`),
        colType,
        fc.constantFrom('unique', 'fk'),
        fc.boolean(),
        cleanDdl,
        (table, col, type, kind, quoted, extra) => {
          const n = (s: string) => (quoted ? q(s) : s);
          const constraint =
            kind === 'unique'
              ? `ADD CONSTRAINT ${n(`${col}_key`)} UNIQUE (${n(col)})`
              : `ADD CONSTRAINT ${n(`${col}_fkey`)} FOREIGN KEY (${n(col)}) REFERENCES "public"."auth_user"("id") ON DELETE restrict ON UPDATE no action`;
          const stmts = [
            ...extra,
            `ALTER TABLE ${n(table)} ADD COLUMN ${n(col)} ${type}`,
            `ALTER TABLE ${n(table)} ${constraint}`,
          ];
          expect(codes(join(stmts))).toEqual([]);
        },
      ),
      RUNS,
    );
  });

  it('L7: any unsafe variation yields exactly one constraintOnExisting', () => {
    const variation = fc.constantFrom(
      'default',
      'notNull',
      'earlierFile',
      'constraintFirst',
      'mixed',
      'check',
      'primaryKey',
      'uniqueIndex',
    );
    fc.assert(
      fc.property(
        ident.map((s) => `t_${s}`),
        ident.map((s) => `c_${s}`),
        colType,
        fc.constantFrom('unique', 'fk'),
        variation,
        (table, col, type, kind, v) => {
          const t = q(table);
          const c = q(col);
          const cols = v === 'mixed' ? `${c}, "old"` : c;
          let constraint =
            kind === 'unique'
              ? `ALTER TABLE ${t} ADD CONSTRAINT "k" UNIQUE (${cols})`
              : `ALTER TABLE ${t} ADD CONSTRAINT "k" FOREIGN KEY (${cols}) REFERENCES "public"."auth_user"("id", "x")`;
          if (v === 'check')
            constraint = `ALTER TABLE ${t} ADD CONSTRAINT "k" CHECK (${c} IS NULL)`;
          if (v === 'primaryKey')
            constraint = `ALTER TABLE ${t} ADD CONSTRAINT "k" PRIMARY KEY (${c})`;
          if (v === 'uniqueIndex') constraint = `CREATE UNIQUE INDEX "k" ON ${t} (${c})`;
          const suffix =
            v === 'default'
              ? ` DEFAULT gen_random_uuid()`
              : v === 'notNull'
                ? ` DEFAULT 1 NOT NULL`
                : '';
          const addCol = `ALTER TABLE ${t} ADD COLUMN ${c} ${type}${suffix}`;
          const stmts =
            v === 'earlierFile'
              ? [constraint]
              : v === 'constraintFirst'
                ? [constraint, addCol]
                : [addCol, constraint];
          expect(codes(join(stmts))).toEqual(['constraintOnExisting']);
        },
      ),
      RUNS,
    );
  });
});
