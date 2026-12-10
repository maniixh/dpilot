# M4 Schema management — design

Date: 2026-11-22 · Branch: `m4-schema` · Builds on M3 (data browsing & SQL editor)

## Intent

M3 lets people work with the rows in tables that already exist. M4 lets them shape the
tables themselves without writing DDL by hand: create a table, add or change a column, add
an index or a foreign key, write a trigger, and create or drop a database. Every change is
shown as SQL before it runs. Success: someone who just created a server in Dpilot can design
a small schema (a few related tables with keys, indexes and a trigger) entirely in the UI.
They should be able to read the SQL it ran, and trust that nothing they didn't touch changed.

## Goals

- **Structure view (M4a)**: the table screen gains tabs, Data · Structure · Indexes ·
  Foreign keys · Triggers · DDL. Each tab is read-only until the user starts editing.
- **Table designer (M4a)**, for MySQL, MariaDB and Postgres:
  - Create, rename and drop tables. Empty a table with TRUNCATE.
  - Table options:
    - MySQL/MariaDB: storage engine, default collation, AUTO_INCREMENT next value, comment.
    - Postgres: comment.
  - Columns: add, drop, rename, and change type, nullability and default. The default can be
    none, a literal, NULL or an expression.
  - More column attributes: comment, collation, generated (stored or virtual, where the
    engine supports it), and auto-increment (MySQL) or identity (Postgres).
  - Column position, on MySQL/MariaDB only.
  - Primary key, and table CHECK constraints (add and drop).
- **Indexes, foreign keys and triggers (M4b):**
  - Indexes: create, drop and rename; unique; method (Postgres); multi-column with order.
    Full-text: MySQL `FULLTEXT`, Postgres a GIN index over `to_tsvector(<config>, …)`.
  - Foreign keys: create, drop and change (drop then add). Columns map to a referenced
    table in the same database (any schema on Postgres), with ON DELETE/ON UPDATE actions.
  - Triggers: create, drop and change (drop then create) with timing, events, row or
    statement level, and a body. Postgres trigger bodies are explained under Triggers below.
- **Databases (M4a):** create a database (and on Postgres a schema) with charset and
  collation. Drop one by typing its name to confirm. On MySQL, change the default
  charset/collation.
- **SQL preview everywhere:** each change produces a statement list the user sees before
  anything runs. The server generates the SQL and runs exactly what it showed.

## Non-goals

- SQLite (still deferred), views/procedures/functions (M5), ERD (M5), import/export (M6).
- Partitioning, tablespaces, table inheritance, Postgres exclusion constraints, MySQL
  spatial/SRID columns, column-level privileges, Postgres domains and custom enum types
  (an existing enum type can be used; one can't be created here).
- Moving a table between databases or schemas.
- Undo. The preview is the safety net; the data is the user's.

## Anti-goals

- **An ALTER that changes something the user didn't touch.** MySQL `MODIFY COLUMN` restates
  the whole column, so a missed attribute (comment, collation, `ON UPDATE`, `INVISIBLE`,
  generated expression, unsigned) is silently dropped. If Dpilot can't represent everything
  about a column, the column is read-only in the designer, with the reason shown.
- **Running SQL other than what was previewed.** This includes SQL sent from the browser:
  the browser sends the structured change, never DDL text.
- **Applying a draft over a table someone changed since it was opened.**
- **DDL through a read-only connection.**
- Unescaped user text in DDL. Identifiers always go through `quoteIdent`, and literals
  through one literal-quoting function per dialect. Type text is validated against a
  grammar. Expressions (defaults, generated columns, checks, index expressions, trigger
  bodies) are SQL the user writes on purpose and go in as-is. That is the same trust as the
  SQL editor; the preview shows them.

## Approaches considered

1. **Edit the DDL text** (show `SHOW CREATE TABLE`, let the user edit it, run the diff).
   Familiar to experts, but there's no reliable way to turn a text diff into ALTERs, and
   Postgres has no `SHOW CREATE TABLE`.
2. **One small dialog per operation.** For example "add column", "drop index" or
   "rename column", each producing one statement. Simple and safe, but creating a table
   needs a whole-table form anyway, and five column tweaks become five round trips.
3. **A draft of the whole table, diffed by the server (chosen).** The screen loads a
   `TableDesign`. The user edits a local copy, and every column, index, FK and check
   remembers its original name. The server diffs the original against the draft and builds
   an ordered statement list per dialect; creating a table is a diff against nothing. The
   user previews and applies. Remembering original names is what tells a rename apart from
   a drop plus an add. Triggers and databases are simple enough to edit one at a time and
   use the same preview/apply flow, without a diff.

## Design

### Reading structure

A new `SchemaAdapter` per engine (beside `DataAdapter`, reached through `explorer.schema()`)
reads one `TableDesign`:

- **Table:** name, schema, kind, comment. MySQL also: engine, collation and auto-increment
  next value.
- **Columns, in order:** name; type text; nullable; default; comment; collation;
  generated (kind, expression); and identity/auto-increment.
  - Postgres identity is `always` or `by default`.
  - MySQL also captures unsigned/zerofill (inside the type text), `ON UPDATE` and
    `INVISIBLE`.
  - The default is a tagged union: `{ kind: "none" }`, `{ kind: "null" }`,
    `{ kind: "literal", text }` or `{ kind: "expression", sql }`. The reader must tell a
    literal from an expression: MySQL via `information_schema.COLUMNS.EXTRA`
    (`DEFAULT_GENERATED`) and MariaDB's quoted `COLUMN_DEFAULT`; Postgres via
    `pg_get_expr` (a literal is a quoted constant with an optional cast).
  - Each column also carries `editable: boolean` and `reason: string | null`. Anything
    unrepresentable makes it read-only, for example spatial types, SRID, or a MariaDB
    `COMPRESSED` column, a MariaDB column-level `CHECK` (MODIFY would drop it), or a MySQL
    binary default that isn't valid UTF-8 text.
  - MySQL binary defaults arrive as `0x…` hex and are decoded to text. MySQL 8 backslash-escapes
    quotes in expression defaults, generation expressions, check clauses and index expressions,
    so the reader unescapes `\\` and `\'` (MySQL only).
- **Primary key, unique and other indexes:**
  - Name, columns (each with direction, MySQL prefix length, or an expression), unique,
    method and full-text.
  - Postgres also: predicate (partial index), shown but not editable.
  - Indexes Dpilot can't rebuild exactly can only be dropped, not changed. That includes
    Postgres indexes with a non-default collation, storage parameters (`reloptions`) or
    descending/nulls-ordered expression parts, and MySQL expression parts with descending order.
- **Checks:** name and expression, plus `editable`/`reason`. Postgres checks that are
  `NO INHERIT` or `NOT VALID` are read-only. MariaDB column-level checks aren't listed; they
  lock their column instead.
- **Foreign keys:**
  - Name, columns, referenced schema/table/columns, on-delete and on-update, plus
    `editable`/`reason`. Postgres FKs that are deferrable, `MATCH FULL/PARTIAL`, `NOT VALID`
    or have `ON DELETE SET` column lists are read-only.
  - The diff rejects (`invalid_request`) any change to a read-only check or FK, including a
    drop and re-add caused by renaming or dropping a referenced column. Dropping it is allowed.
  - Incoming foreign keys (other tables pointing here) are listed read-only, so dropping a
    column warns about them.
- **Triggers:** name, timing, events, level, body, and the Postgres function and `WHEN`.
- **`version`:** a hash of everything above except triggers and the live auto-increment
  counter (`options.autoIncrement`, which moves on every insert) _(Dpilot's call)_. For the
  same reason a draft's `options.autoIncrement` is `null` unless the user typed a new value;
  only a non-null value that differs from the current counter is applied. Triggers
  are applied one at a time, each carrying its own version (a hash of that trigger), so
  saving a trigger doesn't make an open draft stale. Applying a draft carries the version it
  started from. If the table no longer hashes to it, the server answers 409 `stale_design`,
  and the UI offers to reload (keeping nothing) or copy the preview SQL.
- **Postgres `serial`/`bigserial` columns** _(Dpilot's call)_:
  - They are read as their real shape: integer type plus a `nextval(…)` expression default,
    flagged `autoIncrement: "sequence"`. That way an unchanged column produces no
    statements.
  - Removing the default leaves the owned sequence in place, with a warning.
  - New auto-increment columns on Postgres are created as
    `GENERATED BY DEFAULT AS IDENTITY`.

**DDL tab:**

- MySQL: `SHOW CREATE TABLE` plus `SHOW CREATE TRIGGER` for each trigger.
- Postgres: generated by Dpilot's own create builder from the `TableDesign` (create table,
  indexes, comments, triggers), labelled "Generated by Dpilot". It's for reading and
  copying, not a dump; dumps are M6.

### Changing structure

- `POST …/design/preview` with `{ ref | null, version, draft }` returns
  `{ statements: string[], warnings: Warning[], destructive: boolean }`.
- `POST …/design/apply` with the same body plus `confirmed: boolean`. The server rebuilds
  the statements from the draft (the same pure function as preview), checks the version,
  then runs them. If they're destructive and not confirmed, it answers 409
  `confirmation_required` with the statements, as in M3.
- **Destructive:** dropping a table, column, index, FK, check or trigger; TRUNCATE;
  dropping a database or schema; changing a column type; making a column NOT NULL; and
  removing auto-increment/identity.
- **Warnings** are shown above the preview and don't block, for example:
  - "2 foreign keys in other tables reference this column."
  - "Postgres can't reorder columns."
  - "Changing type may fail if existing values don't convert; add a USING expression."
- **Statement order:** drop dependants first (FKs, triggers, indexes, checks), then
  columns, renames, type/attribute changes, new columns, primary key, indexes, checks, FKs,
  comments, and table options last. A rename of the table goes last so earlier statements
  use the old name.
- **MySQL/MariaDB** _(Dpilot's call)_:
  - An apply may run up to three statements, in order:
    1. `ALTER TABLE … DROP FOREIGN KEY`, for any FK being dropped or rebuilt.
    2. The main `ALTER TABLE`, with all column, key, check and option clauses
       comma-separated (`DROP INDEX` comes first, so an index that backs an FK can be
       redefined in one ALTER; checks drop with `DROP CHECK` on MySQL and
       `DROP CONSTRAINT` on MariaDB). With InnoDB atomic DDL, it's all or nothing.
    3. `ALTER TABLE … ADD CONSTRAINT … FOREIGN KEY` for new and rebuilt FKs.
  - This split exists because MySQL rejects dropping and re-adding a same-named FK in one
    ALTER. Empty steps are left out.
  - Changing a column uses `MODIFY` (or `CHANGE` for a rename plus other changes) with the
    full column definition from the draft, which is why every attribute has to be read.
  - Creating a table is one `CREATE TABLE` with columns, keys, checks and FKs inline.
- **Postgres:**
  - Everything runs in one transaction, so a failure leaves the table as it was.
  - Each attribute is its own `ALTER TABLE … ALTER COLUMN` clause.
  - Comments use `COMMENT ON`.
  - A type change can carry an optional `USING` expression (Postgres only).
- **Partial failure (MySQL only):**
  - When a later statement fails after an earlier one succeeded, the reply lists which
    statements ran, which failed, and which never ran.
  - The UI shows that and reloads the design. The draft is not rebased: the failed and
    unrun statements are offered via "Open in SQL editor".
- **Drops never cascade** _(Dpilot's call)_. `DROP TABLE`, `DROP COLUMN` and `DROP SCHEMA`
  use the engine's default RESTRICT behaviour. When dependants block a drop, the engine's
  message is shown, and the preview warns ahead of time about incoming FKs it knows of.
- **Version gates:** features the connected server lacks are disabled with a reason.
  The server version comes from `info()`. Examples:
  - CHECK constraints are enforced only on MySQL 8.0.16+ and MariaDB 10.2+.
  - `RENAME COLUMN` needs MariaDB 10.5+.
  - Postgres virtual generated columns need 18+.
  - Postgres `NULLS NOT DISTINCT` needs 15+.
- **Literals:**
  - Postgres: `'…'` with doubled quotes. The server checks
    `standard_conforming_strings = on` and uses `E''` escaping otherwise.
  - MySQL: the server reads `@@sql_mode`. With `NO_BACKSLASH_ESCAPES` only quotes are
    doubled; otherwise backslashes are escaped too.
  - Literal default values for binary columns are hex literals.
- **Type text** is checked against `name [(args)] [modifiers]`:
  - The name is a known type for the dialect or an existing user type on Postgres (looked
    up).
  - Args are integers, or quoted strings for `ENUM`/`SET`.
  - Modifiers come from an allowlist (`UNSIGNED`, `ZEROFILL`, `[]`, `WITH/WITHOUT TIME
    ZONE`, `CHARACTER SET x`).
  - Anything else is `invalid_request`.
  - The UI offers a type picker per dialect with free text.

### Triggers

- **MySQL/MariaDB:** the body is one statement, or a `BEGIN … END` block, sent as one
  statement without `DELIMITER`.
- **Postgres:** a trigger calls a function.
  - The form has a body field. Dpilot creates or replaces a `plpgsql` function in the
    table's schema, then creates the trigger.
  - _(Dpilot's call)_ The function is named `dpilot_trg_<8-hex hash of schema.table.trigger>`
    so it always fits 63 characters. Its comment `dpilot:trigger` marks it as Dpilot's.
  - The function is found through `pg_trigger.tgfoid`, never by name, so renaming the table
    doesn't break it.
  - Dropping a trigger also drops that function, but only when it carries that mark and no
    other trigger uses it.
  - A trigger whose function Dpilot didn't create shows the function name and its source,
    read-only. It can be dropped; to change it, the user edits it in the SQL editor (proper
    function editing is M5).

### Databases and schemas

- **Create:**
  - MySQL/MariaDB: name, charset and collation, picked from `SHOW CHARACTER SET` and
    `SHOW COLLATION`.
  - Postgres: name, encoding, and locale/collation from `pg_collation`, with
    `TEMPLATE template0` so any encoding works. A schema is created by name only.
- **Drop:** the user types the name to confirm. The server refuses to drop the database the
  connection is configured to use, or Postgres's `postgres` database, and also refuses
  `template0`/`template1`. Hidden system databases stay hidden. Postgres drops use
  `WITH (FORCE)` only if the user ticks "disconnect other sessions" (13+).
- **Alter:** MySQL can change the default charset and collation, which affects new tables
  only (the UI says so). Postgres can only rename.
- After any change, the server drops cached adapters and clients for that database, and the
  web invalidates the target's database list and the sidebar tree.

### Server shape

- `apps/server/src/schema/`:
  - Types.
  - `design-diff.ts`: pure. `diff(original | null, draft) → Change[]`.
  - `mysql-ddl.ts` and `postgres-ddl.ts`: pure. `Change[] → statements`.
  - `literals.ts`, `type-grammar.ts`.
  - `mysql-schema.ts` and `postgres-schema.ts`: catalog readers and apply.
  - `service.ts`.
  - Most tests live on the pure parts. Integration tests round-trip read → draft → apply →
    read against real servers.
- **Routes** under `/api/c/:target/db/:db/`:
  - `design` (GET; `?schema&table`).
  - `design/preview` and `design/apply` (POST). A null ref means create table.
  - `table/preview` and `table/apply` _(Dpilot's call)_ for the sidebar's table actions,
    with body `{ ref, op }` where `op` is `{ kind: "rename", to } | { kind: "truncate" } |
    { kind: "drop" }`. There's no version, since none of these depend on the structure.
  - `triggers/preview` and `triggers/apply`, with body
    `{ ref, op: create | replace | drop, trigger, version }`.
  - `schemas/preview` and `schemas/apply` (Postgres), with ops create, rename and drop.
  - `databases/preview` and `databases/apply` at the target level, with ops create, alter
    and drop.
- **Cache invalidation:** after apply, `explorer` drops the data adapter's table cache
  (M3 caches table meta for 30 s), the completion cache, and the saved design.
- **Errors:** a new `SchemaError`. The codes are `invalid_request` (400), `read_only`
  (403), `not_found` (404), `stale_design` (409), `confirmation_required` (409),
  `unsupported` (409, with a reason) and `ddl_failed` (422, with the engine's message, the
  statement and the statements already applied).

### Web shape

- `features/schema/`: `StructureTab`, `IndexesTab`, `ForeignKeysTab`, `TriggersTab`,
  `DdlTab`, `CreateTableScreen`, `DatabaseDialogs`, `PreviewDialog`, and the pure
  `draft-model.ts`, which handles edits, dirty tracking and validation messages.
- **The table screen keeps its URL and adds `?tab=`.** One draft spans the Structure,
  Indexes and Foreign keys tabs. A bar shows "N changes · Preview · Discard", and leaving
  with unsaved changes asks first.
- **Column editing** is an inline row grid (name, type, null, default, …). Advanced
  attributes (collation, generated, comment, identity, position) live in a side panel for
  the selected column.
- **Sidebar:**
  - Database: "New table", "Drop database".
  - Table: "Rename", "Truncate", "Drop".
  - Target: "New database".
  - Postgres database: "New schema".
- **Preview dialog:**
  - Read-only CodeMirror (reusing M3's editor in read-only mode), warnings, and an Apply
    button.
  - Destructive changes use a red Apply labelled with what's lost, for example "Drop 2
    columns and apply".
  - "Open in SQL editor" copies the statements into a new editor tab, for people who want
    to tweak them.

## Limits

- 1,000 columns per draft, 64 indexes, 64 foreign keys, 64 checks.
- 64 KB per expression or trigger body.
- Identifier length: 64 on MySQL, 63 on Postgres. Longer names are rejected, never
  truncated.

## Testing

- **Unit:**
  - Diff cases: rename vs drop+add, reorder, type change, default kinds, PK change, index
    change = drop+create.
  - Per-dialect builders: exact SQL text.
  - Literal quoting under both MySQL modes.
  - The type grammar, accepting and rejecting cases.
  - The version gates.
  - draft-model.
- **Integration** (`DPILOT_INTEGRATION=1`, on MySQL, MariaDB and Postgres): every column
  attribute survives a round trip, read → unchanged draft → no statements. A MySQL column
  with a comment, collation and `ON UPDATE` keeps them after an unrelated change. Also:
  create a table, alter it, add an FK, a full-text index and a trigger, then drop it; and
  the stale-version 409.
- **Browser:** each tab on MySQL and Postgres against the user's containers, using the
  scratch database `dpilot_m4_check` only, dropped afterwards.

## Left to the builder

The exact catalog queries, component layout within the tabs, the type-picker list contents,
warning wording, and how the hash is computed (any stable hash of the canonical JSON).
