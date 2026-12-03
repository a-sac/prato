/**
 * Migration safety gate (spec 010, ADR-023). Migrations are expand-only and append-only:
 * - `lintMigrationSql` rejects statements that could drop, rewrite or break existing data;
 * - `checkAppendOnly` rejects edits to committed migrations and out-of-order additions;
 * - `checkJournalFiles` makes the lint read exactly the files the migrator runs: journal tags must
 *   be plain `NNNN_name` (`badTag`) and every `.sql` under the folder must be in the journal
 *   (`orphan`).
 * Statements must also be one of a small set of expand-only forms (see `EXPAND_ONLY`); anything
 * else, including procedural bodies (`DO`, functions, triggers, `EXECUTE`) whose text this check
 * cannot see, is `unsupported`. There is no exemption list: a contract migration needs its own
 * `critical` spec that changes this file. The one refinement (spec 011a): a `UNIQUE` or
 * `FOREIGN KEY` on columns added as plain nullable columns earlier in the same file is expand-only.
 *
 * CLI: `node scripts/check-migrations.ts [--base <ref>]` (run from apps/app). Prints codes and file
 * names only, never SQL.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export type LintCode =
  | 'drop'
  | 'rename'
  | 'alterType'
  | 'setNotNull'
  | 'dataRewrite'
  | 'notNullNoDefault'
  | 'constraintOnExisting'
  | 'unsupported';

export interface LintIssue {
  code: LintCode;
  /** 0-based index of the offending statement in the file. */
  statement: number;
}

interface Statement {
  /** Comments removed; literals and quoted identifiers kept. */
  raw: string;
  /** Comments removed; literals become `''` and quoted identifiers become `"_"`. */
  masked: string;
  /** A `$` construct that could not be parsed (unpaired or malformed dollar-quote tag). */
  unparsed: boolean;
}

/**
 * Postgres dollar-quote tags follow identifier rules: a letter or `_` (any non-ASCII character
 * counts as a letter), then letters, digits or `_`. `$` itself is not allowed inside a tag.
 */
const TAG_START = String.raw`[A-Za-z_\u0080-\u{10FFFF}]`;
const DOLLAR_TAG = new RegExp(String.raw`^\$(?:${TAG_START}(?:${TAG_START}|[0-9])*)?\$`, 'u');
/** A `$` directly after one of these continues an identifier instead of opening a quote. */
const IDENT_CONT = /[\w$\u0080-\u{10FFFF}]/u;

/** Splits SQL into statements, stripping `--` and (nested) `/* *\/` comments outside literals. */
function splitStatements(sql: string): Statement[] {
  const out: Statement[] = [];
  let raw = '';
  let masked = '';
  let unparsed = false;
  const push = () => {
    if (raw.trim()) out.push({ raw, masked, unparsed });
    raw = '';
    masked = '';
    unparsed = false;
  };
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const ch = sql.charAt(i);
    const next = sql.charAt(i + 1);
    if (ch === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      i = end < 0 ? n : end;
      raw += ' ';
      masked += ' ';
    } else if (ch === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (sql.startsWith('/*', i)) {
          depth++;
          i += 2;
        } else if (sql.startsWith('*/', i)) {
          depth--;
          i += 2;
        } else i++;
      }
      raw += ' ';
      masked += ' ';
    } else if (ch === "'") {
      const escapes = /(^|[^\w$])[eE]$/.test(sql.slice(Math.max(0, i - 2), i));
      let j = i + 1;
      while (j < n) {
        const c = sql.charAt(j);
        if (escapes && c === '\\') j += 2;
        else if (c === "'" && sql.charAt(j + 1) === "'") j += 2;
        else if (c === "'") break;
        else j++;
      }
      raw += sql.slice(i, j + 1);
      masked += "''";
      i = j + 1;
    } else if (ch === '"') {
      let j = i + 1;
      while (j < n) {
        if (sql.charAt(j) === '"' && sql.charAt(j + 1) === '"') j += 2;
        else if (sql.charAt(j) === '"') break;
        else j++;
      }
      raw += sql.slice(i, j + 1);
      masked += '"_"';
      i = j + 1;
    } else if (ch === '$' && !IDENT_CONT.test(sql.charAt(i - 1)) && !/\d/.test(next)) {
      // Fail closed: a `$` that is neither a positional parameter (`$1`) nor a well-formed,
      // paired dollar-quote tag cannot be masked reliably, so the statement is unsupported.
      const tag = DOLLAR_TAG.exec(sql.slice(i))?.[0];
      const close = tag === undefined ? -1 : sql.indexOf(tag, i + tag.length);
      if (tag === undefined || close < 0) {
        unparsed = true;
        raw += ch;
        masked += ch;
        i++;
      } else {
        const end = close + tag.length;
        raw += sql.slice(i, end);
        masked += "''";
        i = end;
      }
    } else if (ch === ';') {
      push();
      i++;
    } else {
      raw += ch;
      masked += ch;
      i++;
    }
  }
  push();
  return out;
}

const NAME_PART = String.raw`(?:"(?:[^"]|"")*"|[A-Za-z_][\w$]*)`;
const QUALIFIED = String.raw`(${NAME_PART}(?:\s*\.\s*${NAME_PART})?)`;
const CREATE_TABLE = new RegExp(
  String.raw`^\s*CREATE\s+(?:(?:GLOBAL|LOCAL)\s+)?(?:(?:TEMP|TEMPORARY|UNLOGGED)\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?${QUALIFIED}`,
  'i',
);
const ALTER_TABLE = new RegExp(
  String.raw`^\s*ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${QUALIFIED}`,
  'i',
);

/** Postgres identifier folding: unquoted → lower case; quoted keeps case. */
function foldIdent(part: string): string {
  return part.startsWith('"') ? part.slice(1, -1).replaceAll('""', '"') : part.toLowerCase();
}

function nameParts(qualified: string): string[] {
  return (qualified.match(new RegExp(NAME_PART, 'g')) ?? []).map(foldIdent);
}

/** Schema-qualified identity; an unqualified name lives in `public` (the migrator's search path). */
function tableName(qualified: string): string {
  const parts = nameParts(qualified);
  return JSON.stringify(parts.length === 1 ? ['public', ...parts] : parts);
}

/** Expand-only scope is the `public` schema; anything else (or `db.schema.table`) is rejected. */
function outsidePublic(qualified: string): boolean {
  const parts = nameParts(qualified);
  return parts.length > 2 || (parts.length === 2 && parts[0] !== 'public');
}

/** Splits on commas outside parentheses. */
function clauses(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

const ADD_COLUMN =
  /\bADD\s+(?!\s)(?:COLUMN\s+(?!\s))?(?:IF\s+NOT\s+EXISTS\s+)?(?!(?:CONSTRAINT|PRIMARY|UNIQUE|CHECK|FOREIGN|EXCLUDE)\b)/i;
const ADD_CONSTRAINT = /\bADD\s+(?:CONSTRAINT|PRIMARY\s+KEY|UNIQUE|CHECK|FOREIGN\s+KEY|EXCLUDE)\b/i;

const CREATE_UNIQUE_INDEX = new RegExp(
  String.raw`^\s*CREATE\s+UNIQUE\s+INDEX\s+(?:CONCURRENTLY\s+)?(?:(?:IF\s+NOT\s+EXISTS\s+)?${NAME_PART}\s+)?ON\s+(?:ONLY\s+)?${QUALIFIED}`,
  'i',
);
const CREATE_ANY_INDEX = new RegExp(
  String.raw`^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:(?:IF\s+NOT\s+EXISTS\s+)?${NAME_PART}\s+)?ON\s+(?:ONLY\s+)?${QUALIFIED}`,
  'i',
);
const ALTER_TABLE_REST = new RegExp(
  String.raw`^\s*ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?${QUALIFIED}\s*\*?\s+([\s\S]*)$`,
  'i',
);

// ---------- fresh nullable columns (spec 011a, AC7) ----------
//
// `ALTER TABLE t ADD [CONSTRAINT n] UNIQUE (cols)` / `… FOREIGN KEY (cols) REFERENCES …` on an
// existing table is expand-only when every column in `cols` was added to `t` by an earlier
// statement of the same file as a plain nullable column of a built-in type: such a column is all
// NULL, so the constraint cannot fail at deploy time or reject old code's writes. Parsing is
// strict and fails closed: anything unrecognised stays `constraintOnExisting`.

const NAME_LIST = String.raw`${NAME_PART}(?:\s*,\s*${NAME_PART})*`;
const QUALIFIED_NC = String.raw`${NAME_PART}(?:\s*\.\s*${NAME_PART})?`;
const CONSTRAINT_NAME = String.raw`(?:CONSTRAINT\s+${NAME_PART}\s+)?`;
const FRESH_UNIQUE = new RegExp(
  String.raw`^\s*ADD\s+${CONSTRAINT_NAME}UNIQUE\s*\(\s*(${NAME_LIST})\s*\)\s*$`,
  'i',
);
const FK_ACTION = String.raw`(?:ON\s+(?:DELETE|UPDATE)\s+(?:NO\s+ACTION|RESTRICT|CASCADE|SET\s+NULL|SET\s+DEFAULT)|MATCH\s+(?:SIMPLE|FULL)|NOT\s+VALID|NOT\s+DEFERRABLE|DEFERRABLE|INITIALLY\s+(?:DEFERRED|IMMEDIATE))`;
const FRESH_FK = new RegExp(
  String.raw`^\s*ADD\s+${CONSTRAINT_NAME}FOREIGN\s+KEY\s*\(\s*(${NAME_LIST})\s*\)\s*REFERENCES\s+${QUALIFIED_NC}\s*(?:\(\s*${NAME_LIST}\s*\))?(?:\s+${FK_ACTION})*\s*$`,
  'i',
);
/** Built-in types only: a domain could carry a DEFAULT or NOT NULL. */
const BUILTIN_TYPE = String.raw`(?:uuid|text|integer|int[248]?|bigint|smallint|boolean|bool|date|jsonb|json|real|double\s+precision|interval|timestamptz|numeric(?:\s*\(\s*\d+(?:\s*,\s*\d+)?\s*\))?|(?:character\s+varying|varchar|character|char)(?:\s*\(\s*\d+\s*\))?|(?:timestamp|time)(?:\s*\(\s*\d\s*\))?(?:\s+with(?:out)?\s+time\s+zone)?)(?:\s*\[\s*\])*`;
const FRESH_COLUMN = new RegExp(
  String.raw`^\s*ADD\s+(?:COLUMN\s+)?(${NAME_PART})\s+${BUILTIN_TYPE}(?:\s+COLLATE\s+${NAME_PART})?(?:\s+NULL)?\s*$`,
  'i',
);
/** Words that make `ADD <word>` something other than a column name. */
const NOT_A_COLUMN =
  /^(?:column|constraint|primary|unique|check|foreign|exclude|if|key|references|not|null)$/i;

/** Splits on commas outside parentheses and double-quoted identifiers. */
function rawClauses(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quoted = false;
  let cur = '';
  for (const ch of s) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === '(') depth++;
    else if (!quoted && ch === ')') depth--;
    if (!quoted && ch === ',' && depth === 0) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Table identity and raw clauses of an `ALTER TABLE` without literals or dollar quotes. */
function alterClauses(s: Statement): { table: string; clauses: string[] } | null {
  if (s.unparsed || s.masked.includes("''")) return null;
  const m = ALTER_TABLE_REST.exec(s.raw);
  if (!m) return null;
  return { table: tableName(m[1] ?? ''), clauses: rawClauses(m[2] ?? '') };
}

function freshColumn(clause: string): string | null {
  const name = FRESH_COLUMN.exec(clause)?.[1];
  if (name === undefined || NOT_A_COLUMN.test(name)) return null;
  return foldIdent(name);
}

/** The columns of a single-clause UNIQUE/FOREIGN KEY addition, or null. */
function constraintColumns(clauses: readonly string[]): string[] | null {
  if (clauses.length !== 1) return null;
  const clause = clauses[0] ?? '';
  const list = FRESH_UNIQUE.exec(clause)?.[1] ?? FRESH_FK.exec(clause)?.[1];
  return list === undefined ? null : nameParts(list);
}

/** Indices of statements whose constraint only touches fresh nullable columns of this file. */
function freshConstraintStatements(statements: readonly Statement[]): Set<number> {
  const fresh = new Set<string>();
  const exempt = new Set<number>();
  statements.forEach((s, i) => {
    const alter = alterClauses(s);
    if (!alter) return;
    const key = (col: string) => JSON.stringify([alter.table, col]);
    const cols = constraintColumns(alter.clauses);
    if (cols && cols.length > 0 && cols.every((c) => fresh.has(key(c)))) exempt.add(i);
    for (const c of alter.clauses) {
      const col = freshColumn(c);
      if (col !== null) fresh.add(key(col));
    }
  });
  return exempt;
}

interface RuleContext {
  created: ReadonlySet<string>;
  /** The statement adds a UNIQUE/FK constraint on fresh nullable columns only (AC7). */
  freshConstraint: boolean;
}

/** Ordered: the first matching rule names the statement's issue. */
const RULES: readonly [LintCode, (s: Statement, ctx: RuleContext) => boolean][] = [
  ['unsupported', (s) => s.unparsed],
  ['drop', (s) => /\bDROP\b/i.test(s.masked)],
  ['rename', (s) => /\bRENAME\b/i.test(s.masked)],
  [
    'alterType',
    (s) =>
      /\bALTER\s+(?:COLUMN\s+)?(?:"_"|[A-Za-z_][\w$]*)\s+(?:SET\s+DATA\s+)?TYPE\b/i.test(s.masked),
  ],
  ['setNotNull', (s) => /\bSET\s+NOT\s+NULL\b/i.test(s.masked)],
  ['dataRewrite', (s) => /(?<!\bON\s+)\b(?:UPDATE|DELETE|TRUNCATE)\b/i.test(s.masked)],
  [
    'notNullNoDefault',
    (s) =>
      /^\s*ALTER\s+TABLE\b/i.test(s.masked) &&
      clauses(s.masked).some(
        (c) => ADD_COLUMN.test(c) && /\bNOT\s+NULL\b/i.test(c) && !/\bDEFAULT\b/i.test(c),
      ),
  ],
  [
    'constraintOnExisting',
    (s, { created, freshConstraint }) => {
      const m = ALTER_TABLE.exec(s.raw);
      return (
        !!m &&
        ADD_CONSTRAINT.test(s.masked) &&
        !created.has(tableName(m[1] ?? '')) &&
        !freshConstraint
      );
    },
  ],
  [
    // A unique index on an existing table fails at deploy time when duplicates exist.
    'constraintOnExisting',
    (s, { created }) => {
      const m = CREATE_UNIQUE_INDEX.exec(s.raw);
      return !!m && !created.has(tableName(m[1] ?? ''));
    },
  ],
  [
    'unsupported',
    (s) => {
      const m = CREATE_TABLE.exec(s.raw) ?? ALTER_TABLE.exec(s.raw) ?? CREATE_ANY_INDEX.exec(s.raw);
      return !!m && outsidePublic(m[1] ?? '');
    },
  ],
];

/**
 * Allowlist of expand-only statement forms, matched on the masked text (literals and procedural
 * bodies hidden). A statement that matches none of them is `unsupported`.
 */
const EXPAND_ONLY: readonly RegExp[] = [
  /^\s*CREATE\s+(?:(?:GLOBAL|LOCAL)\s+)?(?:(?:TEMP|TEMPORARY|UNLOGGED)\s+)?TABLE\b/i,
  /^\s*CREATE\s+(?:UNIQUE\s+)?INDEX\b/i,
  /^\s*CREATE\s+TYPE\b/i,
  /^\s*ALTER\s+TYPE\b[\s\S]*\bADD\s+VALUE\b/i,
  // No CREATE SCHEMA: expand-only scope is the `public` schema.
  /^\s*COMMENT\s+ON\b/i,
];

/** Drops parenthesised text, leaving only depth-0 tokens. */
function topLevel(s: string): string {
  let depth = 0;
  let out = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (depth === 0) out += ch;
  }
  return out;
}

/**
 * `CREATE TABLE … AS <query>` runs arbitrary SQL (function calls, copies of person data). A
 * depth-0 `AS` is only legal there; `GENERATED … AS (…)` and `CAST(… AS …)` sit inside parentheses.
 */
function isCreateTableAs(s: Statement): boolean {
  return (
    /\bAS\s*\(?\s*(?:SELECT|WITH|VALUES|TABLE|EXECUTE)\b/i.test(s.masked) ||
    /\bAS\b/i.test(topLevel(s.masked))
  );
}

function isExpandOnly(s: Statement): boolean {
  if (CREATE_TABLE.test(s.masked) && isCreateTableAs(s)) return false;
  if (EXPAND_ONLY.some((re) => re.test(s.masked))) return true;
  // ALTER TABLE is allowed only when every action is an ADD (COLUMN or CONSTRAINT).
  const m = ALTER_TABLE_REST.exec(s.masked);
  return !!m && clauses(m[2] ?? '').every((c) => /^\s*ADD\b/i.test(c));
}

/** Pure. Reports one issue per statement that is not expand-only. */
export function lintMigrationSql(sql: string): LintIssue[] {
  const statements = splitStatements(sql);
  const created = new Set<string>();
  for (const s of statements) {
    const m = CREATE_TABLE.exec(s.raw);
    if (m) created.add(tableName(m[1] ?? ''));
  }
  const fresh = freshConstraintStatements(statements);
  const issues: LintIssue[] = [];
  statements.forEach((s, statement) => {
    const ctx = { created, freshConstraint: fresh.has(statement) };
    const hit = RULES.find(([, test]) => test(s, ctx));
    if (hit) issues.push({ code: hit[0], statement });
    else if (!isExpandOnly(s)) issues.push({ code: 'unsupported', statement });
  });
  return issues;
}

// ---------- append-only ----------

export interface FileChange {
  /** git status letter, possibly with a score (`R087`). */
  status: string;
  path: string;
  newPath?: string;
}

/** One entry of drizzle-kit's `meta/_journal.json`. */
export interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
  version?: string;
  breakpoints?: boolean;
}

export type AppendCode =
  'modified' | 'deleted' | 'journalRewritten' | 'outOfOrder' | 'badTag' | 'orphan';

export interface AppendIssue {
  code: AppendCode;
  file: string;
}

const JOURNAL_FILE = 'meta/_journal.json';
const MIGRATION_FILE = /(?:^|\/)(?:meta\/\d+_snapshot\.json|[^/]+\.sql)$/;

const sameEntry = (a: JournalEntry, b: JournalEntry | undefined) =>
  !!b &&
  a.idx === b.idx &&
  a.when === b.when &&
  a.tag === b.tag &&
  a.version === b.version &&
  a.breakpoints === b.breakpoints;

/**
 * Pure. `changes` are the migration-folder changes between base and head; journals are `null`
 * when absent.
 */
export function checkAppendOnly(
  changes: readonly FileChange[],
  base: readonly JournalEntry[] | null,
  head: readonly JournalEntry[] | null,
): AppendIssue[] {
  const issues: AppendIssue[] = [];
  for (const c of changes) {
    if (!MIGRATION_FILE.test(c.path)) continue;
    const s = c.status.charAt(0);
    if (s === 'M' || s === 'T') issues.push({ code: 'modified', file: c.path });
    if (s === 'D' || s === 'R') issues.push({ code: 'deleted', file: c.path });
  }
  if (base) {
    const prefix = head !== null && base.every((e, i) => sameEntry(e, head[i]));
    if (!prefix) issues.push({ code: 'journalRewritten', file: JOURNAL_FILE });
  }
  const baseEntries = base ?? [];
  const baseTags = new Set(baseEntries.map((e) => e.tag));
  for (const e of head ?? []) {
    if (baseTags.has(e.tag)) continue;
    if (baseEntries.some((b) => b.when >= e.when || b.idx >= e.idx)) {
      issues.push({ code: 'outOfOrder', file: e.tag });
    }
  }
  return issues;
}

/** drizzle-kit tags. The migrator joins the tag into a path unchecked, so `/` and `..` are out. */
const TAG = /^\d{4}_[a-z0-9_]+$/;

/**
 * Pure. The migrator runs `<migrations>/<tag>.sql` for every journal entry, so the lint must read
 * exactly those files. `sqlFiles` are every `.sql` path under the migrations folder (recursive,
 * `/`-separated, relative to it). Returns the issues and the files to lint.
 */
export function checkJournalFiles(
  head: readonly JournalEntry[] | null,
  sqlFiles: readonly string[],
): { issues: AppendIssue[]; lint: string[] } {
  const issues: AppendIssue[] = [];
  const lint: string[] = [];
  (head ?? []).forEach((e, i) => {
    if (typeof e.tag === 'string' && TAG.test(e.tag)) lint.push(`${e.tag}.sql`);
    else issues.push({ code: 'badTag', file: `${JOURNAL_FILE} entry ${String(i)}` });
  });
  const referenced = new Set(lint);
  for (const f of [...sqlFiles].sort()) {
    if (!referenced.has(f)) issues.push({ code: 'orphan', file: f });
  }
  return { issues, lint };
}

/** Parses `git diff --name-status` output. */
export function parseNameStatus(out: string): FileChange[] {
  return out
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => {
      const [status = '', path = '', newPath] = l.split('\t');
      return newPath === undefined ? { status, path } : { status, path, newPath };
    });
}

// ---------- CLI ----------

const MIGRATIONS = 'server/db/migrations';

function parseJournal(text: string): JournalEntry[] {
  const j = JSON.parse(text) as { entries?: unknown };
  if (!Array.isArray(j.entries)) throw new Error('journal has no entries');
  return j.entries as JournalEntry[];
}

function git(args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function main(argv: string[]): number {
  const at = argv.indexOf('--base');
  const base = at >= 0 ? argv[at + 1] : 'origin/develop';
  if (!base || !/^[\w][\w./~^-]*$/.test(base)) {
    console.error('check-migrations: invalid --base ref');
    return 2;
  }
  const mergeBase = git(['merge-base', base, 'HEAD']).trim();
  const changes = parseNameStatus(
    git(['diff', '--name-status', '--no-renames', mergeBase, 'HEAD', '--', MIGRATIONS]),
  );
  const headPath = `${MIGRATIONS}/${JOURNAL_FILE}`;
  // Fail closed: only a journal that is absent at the base (the first migration lands in the same
  // change) means "no base journal". A git error or a malformed journal throws.
  const atBase = git(['ls-tree', '--name-only', mergeBase, '--', headPath]).trim();
  const baseJournal = atBase ? parseJournal(git(['show', `${mergeBase}:./${headPath}`])) : null;
  const headJournal = existsSync(headPath) ? parseJournal(readFileSync(headPath, 'utf8')) : null;

  const lines: string[] = checkAppendOnly(changes, baseJournal, headJournal).map(
    (i) => `${i.code}\t${i.file}`,
  );
  // Lint what the migrator will run (journal tags), and fail on any `.sql` it would not run.
  const sqlFiles = existsSync(MIGRATIONS)
    ? readdirSync(MIGRATIONS, { recursive: true, encoding: 'utf8' })
        .map((f) => f.split(sep).join('/'))
        .filter((f) => f.endsWith('.sql'))
    : [];
  const files = checkJournalFiles(headJournal, sqlFiles);
  for (const i of files.issues) lines.push(`${i.code}\t${i.file}`);
  // A tag without its file throws here, so the gate fails closed.
  for (const f of files.lint) {
    for (const i of lintMigrationSql(readFileSync(`${MIGRATIONS}/${f}`, 'utf8'))) {
      lines.push(`${i.code}\t${MIGRATIONS}/${f}`);
    }
  }
  if (lines.length) {
    console.error('check-migrations: migrations must be expand-only and append-only (ADR-023)');
    for (const l of lines) console.error(l);
    return 1;
  }
  console.log(
    `check-migrations: ok (${String(files.lint.length)} files, base ${mergeBase.slice(0, 7)})`,
  );
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (err) {
    const why = err instanceof Error ? (err.message.split('\n')[0] ?? '') : 'unknown error';
    console.error(`check-migrations: could not read migration state (${why})`);
    process.exitCode = 2;
  }
}
