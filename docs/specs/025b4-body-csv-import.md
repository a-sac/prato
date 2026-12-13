---
id: 025b4
slug: body-csv-import
milestone: M2
critical: true         # person-private health data: validation that gates writes (025b4), create-only migration + privacy boundary (025b4a)
deps: [025b1, 025b2]
blocked_on: ""
---

# 025b4 — Import a body-composition CSV export: parser and merge rules (domain); storage/API and screen decided for 025b4a/025b4b

The full item (parser, new table, batch API, preview screen) is about 1,650 changed lines, so it splits like 025b: **025b4** (this build: pure domain, ~320 src + ~300 tests, critical), **025b4a** (table + API, critical, ~540), **025b4b** (screen pt-PT, not critical, ~500). Designs are settled below; the split is to be recorded in `docs/backlog.md` (not edited by this spec).

## Goal
A person who uses a body-composition scale can bring its history into Prato in one step instead of typing each reading (owner decision Q3, ADR-038). The file is read on the device, shown as a preview, and only confirmed, validated values are saved. Body fat % then feeds the estimate under the existing recency rules; the other values are stored for reference, tagged and visible, never judged (safety 5–7).

## Acceptance criteria (025b4, domain)
- [ ] AC1 Parse. `parseBodyCsv(text, today)` returns `{ ok: true; value: BodyCsvParse } | { ok: false; error: 'refused'; code: RefusalCode; field?: BodyField; columns?: string[] }`; pure, total (never throws on any string), linear time. `BodyCsvParse = { rows: BodyImportRow[]; skipped: { line; date: IsoDate | null; reason: SkipReason; field?: BodyField }[]; columns: { mapped: BodyField[]; unknown: string[] } }`. `rows` are sorted by date, one per date, each passing AC5.
- [ ] AC2 Dialect. Strips a BOM; accepts `\n`/`\r\n`; RFC 4180 quotes; the delimiter is the single one of `,` `;` tab that splits the header into ≥ 2 cells (else `ambiguousDelimiter`). The first non-empty line is the header. Cells are trimmed; `-` and empty mean absent; a row whose cell count differs from the header is skipped (`badRow`). Only cells of mapped columns are read. Numbers match `^\d{1,4}([.,]\d{1,2})?$` only (no signs, exponents or grouping: `1,650` and `1.650` are `badNumber`, never read as thousands); a file using both `.` and `,` as decimal marks in mapped columns is refused (`mixedDecimals`). Values are rounded to the stored step (0.1 kg, 0.1 %, 0.01 ratio, 1 kcal); the level must be an integer.
- [ ] AC3 Headers. A header is normalised (NFC, lower case, inner spaces collapsed, trailing `.` dropped, trailing `(unit)` split off) and matched **exactly** against `BODY_CSV_ALIASES` (table below); no fuzzy or substring match. Any other column is ignored and listed in `columns.unknown` (text cut to 40 chars, ≤ 60 items). Refused, never guessed: no date column or no weight column (`unrecognised`), two columns mapping to one field (`duplicateColumn`), a recognised name with another unit, e.g. `lb`, `kJ` (`unsupportedUnit`, no conversion). These three refusals carry the header names in `columns` (same bounds) so the screen can list them.
- [ ] AC4 Dates. Year-first forms only: `YYYYMMDDHHmmss`, `YYYYMMDD`, `YYYY-MM-DD` / `YYYY/MM/DD` with an optional time. The calendar date is taken as written (no time-zone maths). A cell shaped like `D/M/Y` or `M/D/Y` refuses the file (`ambiguousDate`); any other unreadable date skips the row (`badDate`). Several rows on one date: the latest time wins and the others are `sameDayEarlier`; identical rows collapse; without times and with different values all are `sameDayConflict`.
- [ ] AC5 Row validation. `validateBodyImportRow(row, today)` (shared with the server): `date` in [2000-01-01, today]; `weightKg` required, bounds from `ESTIMATE_BOUNDS`; `bodyFatPct` per `ESTIMATE_BOUNDS`; `BODY_COMPOSITION_BOUNDS`: `fatMassKg` 1–150, `skeletalMuscleKg` 5–90, `fatFreeMassKg` 20–200 (step 0.1), `waistHipRatio` 0.50–1.50 (step 0.01), `visceralFatLevel` int 1–30, `deviceBmrKcal` int 500–5000. Cross-checks when all operands are present: `fatMassKg < weightKg`, `fatFreeMassKg < weightKg`, `skeletalMuscleKg < fatFreeMassKg`, `|fatMassKg / weightKg · 100 − bodyFatPct| ≤ 1.0`, `|fatMassKg + fatFreeMassKg − weightKg| ≤ 0.5`. A failing row is skipped whole (`noWeight`, `futureDate`, `badNumber`, `outOfBounds`, `inconsistent`, with the field where there is one); values are never clamped or partly kept.
- [ ] AC6 Limits. Refused as `tooLarge` above 1,048,576 characters, 2,000 data rows or 120 columns; `empty` with no data row; `badEncoding` when the text holds U+0000 or U+FFFD.
- [ ] AC7 Merge plan. `planBodyImport(stored, rows)` is pure and returns per date `create | fill | same | skip` plus the values to write and `kept: BodyField[]` (fields whose stored value differs from the file's and stays). Stored values always win: the import only adds new days and fills fields that are empty (waist is never touched). If the stored weight of that day differs from the row's by more than `ESTIMATE_BOUNDS.bodyFatMaxWeightChangeKg` (3 kg) the row is `skip` (`weightConflict`): a reading is never paired with a weight it was not taken at.
- [ ] AC8 Estimates untouched. `estimates/` imports nothing from `body-import/` and is not edited; `deviceBmrKcal`, masses, ratio and level are never an equation input (import-list test).
- [ ] Privacy: outputs carry no `personId` or name. `rows` and `skipped` never contain input text (marker test); only `columns.unknown` and a refusal's `columns` echo header cells, bounded, for on-device display. No data cell of an unknown column is ever returned.
- [ ] pt-PT copy / a11y: N/A here (codes only); copy decided for 025b4b below. Token budget: no MCP change in any sub-item (025b3's `body` tool never returns composition).

## Design
- **Domain (pure)** `packages/domain/src/body-import/`: `types.ts`, `bounds.ts` (`BODY_COMPOSITION_BOUNDS`, `BODY_CSV_LIMITS`), `aliases.ts`, `csv.ts` (tokenizer), `parse.ts`, `validate.ts`, `plan.ts`, `index.ts`. Reuses `Result`/`Issue` (ADR-017), `isIsoDate`, `ESTIMATE_BOUNDS`. `today` is injected. No new dependency.
- **`BODY_CSV_ALIASES`** (normalised name → field, required unit). S1: header of an English, imperial-unit export in a public third-party parser's fixture (github.com/ayovev/swift, `tests/fixtures/inbody-sample-export.csv`, `src/types/inbody.ts`: 44 columns, `date` as `YYYYMMDDHHmmss`, `-` for absent, comma, `.` decimals). S2: a second public parser of a Korean-language export (github.com/SimpleorNothing/health-manager, `src/inbody.js`: same timestamp, units `(kg)`, `(%)`, `(kcal)`, BOM). So headers follow the app language and units follow the app settings. S3: the maker's result-sheet terms. Only header names are taken from these sources, never a value.

  | Field | Name (EN) | Unit | Source |
  |---|---|---|---|
  | `date` | `date` | – | S1 |
  | `weightKg` | `weight` | `kg` | S1 (name), S2 (unit) |
  | `bodyFatPct` | `percent body fat` | `%` | S1 |
  | `fatMassKg` | `body fat mass` | `kg` | S1 |
  | `skeletalMuscleKg` | `skeletal muscle mass` | `kg` | S1 |
  | `fatFreeMassKg` | `fat free mass` | `kg` | S3 (not in S1's header; never derived from soft lean mass) |
  | `waistHipRatio` | `waist hip ratio`, `waist-hip ratio` | none | S1, S3 |
  | `visceralFatLevel` | `visceral fat level` | `level` or none | S1 |
  | `deviceBmrKcal` | `basal metabolic rate` | `kcal` | S1 (name), S2 (unit) |
  | pt-PT names | from the owner's header line (below) | | approval issue |

  Not mapped (listed as unknown): device model, soft lean mass, BMI, score, segmental and water columns, visceral fat area, device-estimated waist circumference (not a tape measure, so never `waistCm`).
- **Synthetic sample** (`packages/domain/test/fixtures/body-export.synthetic.csv`; invented values, structure of S1 in metric units; with `today = 2026-12-13`: 2 rows kept, 3 skipped as `sameDayEarlier`, `noWeight`, `futureDate`, 4 unknown columns):
  ```csv
  date,Measurement device.,Weight(kg),Skeletal Muscle Mass(kg),Soft Lean Mass(kg),Body Fat Mass(kg),BMI(kg/m²),Percent Body Fat(%),Basal Metabolic Rate(kcal),InBody Score,Waist Hip Ratio,Visceral Fat Level(Level)
  20260105073000,H00,70.0,33.0,54.9,12.0,22.9,17.1,1623,80,0.85,5
  20260105191500,H00,70.4,33.1,55.2,12.1,23.0,17.2,1629,80,0.85,5
  20260112072500,H00,69.6,33.2,55.0,11.6,22.7,16.7,1623,81,0.84,-
  20260119073100,H00,-,-,-,-,-,-,-,-,-,-
  20270101080000,H00,69.0,33.0,54.6,11.4,22.5,16.5,1614,81,0.84,5
  ```

### Owner step (approval issue)
The pt-PT header cannot be confirmed from public sources. The owner pastes **only the first line** of their export (column names, no values) into the approval issue; the implementer adds each name that matches a field to `aliases.ts` with the issue as source, plus a test. Without it the English names above work and any other file is refused with the "Colunas encontradas" list, which shows the names to add later. If that line holds anything besides column names (a name, an id, numbers), the owner pastes nothing and says so. Nothing from `data/` is read.

### Decided for 025b4a (storage + API, critical)
- **Table** (create-only migration, next free number, e.g. `0018_body_composition`; `person` in `TABLE_SCOPE`, `'self'` in `PEER_CATEGORY`, `ROW_ARBITRARIES` entry with a parent measurement): `body_composition (id, person_id → person ON DELETE CASCADE, measured_on date NOT NULL, fat_mass_g int, skeletal_muscle_g int, fat_free_mass_g int, whr_centi smallint, visceral_fat_level smallint, device_bmr_kcal smallint, source text NOT NULL CHECK IN ('import','app','claude'), timestamps)`; `UNIQUE (person_id, measured_on)`; `FOREIGN KEY (person_id, measured_on) → body_measurement (person_id, measured_on) ON DELETE CASCADE` (no orphan after a day is deleted, same person by construction; pattern of ADR-085); CHECKs mirror AC5 (g multiples of 100) and ≥ 1 value non-null.
- **`source`**: `body_measurement_source_check` cannot gain `'import'` (010's lint: `drop` and `constraintOnExisting`). Days created by the import are written with `source: 'app'` (they arrive through the app session); the provenance `import` lives on the sibling `body_composition` row. The new CHECK lists all three writers now, so it never needs widening.
- **Route** `POST /api/me/measurements/import` (`requireSession` + `requireScope`, same-origin guard, `no-store`, 128 KiB): body `{ dryRun: boolean, rows: BodyImportRow[] }`, 1–500 rows, unique dates. Only the nine known keys are read (a forged `personId` is ignored). Every row is re-validated with AC5; any failure is 400 `{ code: 'IMPORT_INVALID', issues }` (codes, paths, numbers) and nothing is written. Otherwise one transaction through `sdb.own` in `server/measurements/import.ts`: read both tables for the date range, `planBodyImport`, and unless `dryRun` bulk-insert new days and update fills (`retryOnUnique` re-plans once). 200 `{ saved, results: [{ date, action, kept }] }`, no values echoed. Idempotent: a repeat gives all `same` and writes nothing.
- **Reads**: entries of `GET /api/me/measurements` and `/:date` gain `composition: { fatMassKg, skeletalMuscleKg, fatFreeMassKg, waistHipRatio, visceralFatLevel, deviceBmrKcal } | null` (additive). `DELETE /:date` removes both rows (FK). `PUT /:date` leaves composition as is. `currentEstimate` does not read the new table.
- **ADR-038 rules**: imported body fat % is an ordinary dated reading, so ADR-060 applies on read, unchanged: usable ≤ 90 days before the reference weight, wider after 30 days, age shown, stale when the weight of its day is > 3 kg from the reference weight. The import keeps older rows as history (they raise at most `bodyFatIgnored`) and never writes `estimate_profile`, so the review status follows 025b AC9. The 3 kg rule also gates the merge (AC7).

### Decided for 025b4b (screen, not critical; deps 025b4a, 025b2)
- "Eu → Medições" gains the button **Importar ficheiro CSV** → lazy route `/eu/medicoes/importar`. A labelled native file input (`accept=".csv,text/csv"`, ≥ 44 px), size check before `file.text()`, `parseBodyCsv` on the device. The file and its text are never sent, never put in the query cache, `localStorage`, `sessionStorage`, IndexedDB or the service worker; the parse result lives in component state and is dropped on save, cancel or leave.
- Preview: online, a `dryRun` call (≤ 500 rows per request, sequential) gives the counts; offline the parse result shows and saving is disabled with `screens.body.errors.offline`. Refusals use the `danger` notice (`role="alert"`, icon and text); skipped rows and kept values use the `info` tone, never red and never a judgement of a value. Focus moves to the preview heading, then to the result notice. Lists are real `<ul>`s; 360 px without overflow; axe clean in both themes.
- The Medições list shows a second line on days with composition; values are plain numbers with units, no ranges, colours or trends.
- **Copy** (`screens.body.import.*`, generic, no brand):
  - `entry`: "Importar ficheiro CSV" · `title`: "Importar medições" · `pick`: "Escolher ficheiro CSV" · `reading`: "A ler o ficheiro…"
  - `intro`: "Escolhe o ficheiro CSV exportado pela app da tua balança de composição corporal. O ficheiro é lido neste dispositivo: não é enviado nem guardado. Só os valores que confirmares ficam no Prato."
  - `units`: "Unidades aceites: kg, % e kcal."
  - `previewTitle`: "Antes de guardar" · `create`: "Dias novos: {count}" · `fill`: "Dias que já tens e ficam mais completos: {count}" · `same`: "Dias já guardados, sem alterações: {count}"
  - `kept`: "Quando um dia já tem um valor, esse valor mantém-se. O ficheiro só acrescenta o que falta."
  - `estimateNote`: "A gordura corporal entra nas estimativas enquanto for recente (até 90 dias). Os outros valores ficam só para consulta."
  - `skippedTitle`: "Linhas que não entram: {count}" · `skippedRow`: "Linha {line} ({date}): {reason}" · `skippedRowNoDate`: "Linha {line}: {reason}"
  - `reason.badDate`: "data ilegível" · `futureDate`: "data futura" · `noWeight`: "sem peso" · `badNumber`: "número ilegível em {field}" · `outOfBounds`: "{field} fora dos limites que o Prato aceita" · `inconsistent`: "os valores não batem certo entre si" · `sameDayEarlier`: "há uma medição mais tarde no mesmo dia" · `sameDayConflict`: "medições diferentes no mesmo dia, sem hora" · `badRow`: "número de colunas diferente do cabeçalho" · `weightConflict`: "o peso já guardado nesse dia difere mais de 3 kg"
  - `unknownTitle`: "Colunas que o Prato não guarda" · `columnsFound`: "Colunas encontradas"
  - `refused.unreadable` (`empty`, `badEncoding`, `ambiguousDelimiter`): "Não foi possível ler este ficheiro. Confirma que é o ficheiro CSV exportado pela app da balança."
  - `refused.tooLarge`: "Este ficheiro é demasiado grande. O limite é 1 MB e 2000 linhas."
  - `refused.unrecognised`: "O Prato não reconhece as colunas deste ficheiro. Nada foi guardado."
  - `refused.duplicateColumn`: "Há mais de uma coluna para {field}. Para não adivinhar, o Prato não importa este ficheiro."
  - `refused.unsupportedUnit`: "Este ficheiro usa unidades que o Prato não lê (por exemplo, libras ou kJ). Na app da balança, escolhe kg e kcal e exporta outra vez."
  - `refused.ambiguous` (`ambiguousDate`, `mixedDecimals`): "As datas ou os números deste ficheiro podem ser lidos de mais de uma maneira. Para não adivinhar, o Prato não importa este ficheiro."
  - `save`: "Guardar" · `saving`: "A guardar…" · `cancel`: "Cancelar" · `nothing`: "Não há nada de novo para guardar."
  - `saved`: "Importação concluída. Dias novos: {created}. Dias completados: {filled}."
  - `partial`: "A ligação falhou a meio. Repete a importação: os dias já guardados não mudam."
  - `field.*`: "peso" · "gordura corporal" · "massa gorda" · "massa muscular esquelética" · "massa isenta de gordura" · "relação cintura-anca" · "nível de gordura visceral" · "metabolismo basal indicado pela balança"
  - `screens.body.measurements.composition`: "Composição corporal (importada): {values}" · `deviceBmr`: "metabolismo basal indicado pela balança: {value} kcal (só referência)"

## Test plan
- **Property tests** (fast-check, seeded, ≥ 200 runs; generator `test/arbitraries/body-csv.ts` renders synthetic rows under a random dialect: delimiter, decimal mark, quoting, EOL, BOM, header case and spacing, column order, absent marker, date form, extra columns): B1 round-trip `parse(render(rows, dialect)).rows` equals `rows`, nothing skipped. B2 the same rows with `.` or `,` decimals parse to equal values; mixing them is `mixedDecimals`; no cell with three digits after a mark is ever read as a number. B3 adding unknown columns (any header, any cells, `§` markers) changes neither `rows` nor `skipped`, lists them all, and no marker appears outside `columns.unknown`. B4 any string gives `ok` or `refused`, never throws, deterministic, frozen input unchanged. B5 every output row passes AC5, dates unique and ≤ today. B6 same-day choice is invariant under row order. B7 single-fault injection on AC5 gives exactly that code and path. B8 `planBodyImport`: applying the plan then planning again is all `same`; no stored non-null value changes; `skip` iff |Δ weight| > 3 kg.
- **Example tests**: the synthetic sample (2 kept, 3 skipped, 4 unknown); `lb`/`kJ` header refused; `05/01/2026` refused; duplicate weight column refused; import-list test (AC8); coverage of `body-import/` 100 %.
- **Contract + isolation (025b4a)**: schema by SQLSTATE; migration is create-only (`CREATE TABLE` plus `ALTER TABLE … ADD CONSTRAINT` on the new table only); dry run writes nothing; repeat is idempotent; fill keeps stored values; `weightConflict`; 400 on an invalid row, duplicate date, 501 rows, oversize body; delete of a day removes its composition. `seedLinkedHouseholds`: A's import never appears in any B or C response whatever A's switches (twin run byte-identical); forged `personId` ignored; cross-origin 403; the log spy never sees a value; deleting A cascades only A's rows; the estimate is identical with and without composition rows.
- **E2E (025b4b)**, `mobile-360`: pick the synthetic file → preview counts and skipped reasons → save → entries listed → pick again → "nada de novo"; a refused file shows the alert and saves nothing; request spy: no multipart upload and no request body holds a marker placed in an unknown column; storage holds no marker; ≥ 44 px targets, no overflow, axe clean on each step.

## Out of scope
Unit conversion (lb, kJ, inch); day-first dates; other brands' exports; editing composition by hand; charts of composition; peer view (025b2b must classify `composition` in its facet map, `self` until then); MCP; export/deletion screens (066).

## Risks / notes
- Critical: reviewers check that stored values are never overwritten, that no unknown-column data leaves the device, that the new table is reachable only through `sdb.own`, and that nothing here feeds or edits `estimates/`.
- Consumer bioimpedance is noisy and the device BMR is itself an estimate: all of it is labelled as reference, and only body fat % reaches the estimate, through ADR-060's widening hull.
- Public samples may be other people's real readings: copy header names only. Fixtures are synthetic. Never read `data/`.

## Owner questions (defaults apply unless changed in the approval issue)
- **Q1 Existing days.** Default: your stored values stay and the file only adds what is missing. Alternative: the file replaces weight and body fat % on days it has (a later re-import would undo manual corrections).
- **Q2 Units.** Default: metric only (kg, %, kcal); other units are refused with a hint. Alternative: convert lb/kJ.
- **Q3 Several readings in a day.** Default: keep the latest. Alternative: keep the first of the day.

## Decision record
ADR-105 in `docs/decisions.md` (proposed; owner approval pending).
