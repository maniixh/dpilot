# M5 Relationships & Routines Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Help people understand a MySQL, MariaDB or PostgreSQL database: an ER diagram, a
printable schema document, screens for views, procedures and functions, running routines
with parameters, and light create/edit/drop of views and routines through preview and apply.

**Architecture:**

- The query runner learns to return every result set of a statement, so `CALL` works.
  Routine runs and materialized-view refreshes are statements the server builds from
  structured input, and they run through the existing `QueryService` (cancel, history,
  read-only transaction).
- New catalog readers on `SchemaAdapter` read routine and view details and a whole-database
  `SchemaOverview` in a fixed number of queries.
- Pure modules build routine calls, check definition text, and build definition DDL. A
  `DefinitionsService` ties them to the adapters and `QueryService`.
- On the web: view and routine screens, a run form, a definition editor that reuses M4's
  preview dialog, a lazy-loaded React Flow + ELK diagram, and a print page.

**Tech Stack:** Bun 1.4.4 (`Bun.SQL`, `mysql2` only if Task 1's spike fails), Hono 4, Zod 4,
React 19, TanStack Query 5, CodeMirror 6, wouter 3, `@xyflow/react`, `elkjs` (web worker),
`html-to-image`.

**Spec:** `docs/superpowers/specs/2026-12-05-m5-relationships-design.md`. Read it before any
task. It fixes the statements built per engine, the read-only rules, the destructive cases,
the diagram thresholds, the print content and the limits, none of which this plan repeats.

## Global Constraints

- **Typing and validation:** strict types; Zod at every boundary (request bodies, query
  strings, driver rows). No `any`, and no unchecked `as` on external data. Every request
  schema is `.strict()`.
- **What `app.ts` may import:** nothing it imports (even indirectly) may import `node:*` or
  `bun:*` or use Bun globals. Web Crypto is allowed. Bun-backed implementations are wired in
  `cli/run.ts` and `testing/build-app.ts`.
- **Text going into SQL:**
  - Identifiers only through `quoteIdent(dialect, name)` (`engines/dialect.ts`).
  - Parameter values only through `quoteLiteral(mode, text)` (`schema/literals.ts`). Never
    bound parameters, so the shown statement is the run statement.
  - Definition text (view and routine source) is user-authored and goes in as written, after
    `checkDefinition` accepts it.
- **Limits (from the spec):**
  - Overview: ≤ 2,000 tables and ≤ 50,000 columns, else `unsupported`.
  - Diagram: focus mode by default above 80 tables, "Show all" disabled above 400, 30
    columns per node before "+N more".
  - Definition text ≤ 1 MB. Run values ≤ 64 KB each, ≤ 100 parameters.
  - Run results use M3's caps (10,000 rows; first and last 50 outcomes).
- **Read-only connections:**
  - No definition preview or apply (`read_only`, 403), and no refresh.
  - Procedures are refused. Functions run in the runner's read-only, rolled-back
    transaction.
- **Data and connections:**
  - Never touch `dpilot-test-mysql` or `dpilot-test-dpilot` beyond the scratch database
    `dpilot_m5_check`, which must be dropped after use.
  - Integration tests (`DPILOT_INTEGRATION=1`) create their own `it-*` containers in
    `apps/server/src/engines/integration.test.ts`.
- **Tooling:**
  - Biome: `lineWidth: 100`, 2-space indent, double quotes. Check with
    `bunx biome check apps packages scripts docs` (the untracked
    `.claude/settings.local.json` is not part of the repo).
  - Typecheck: `bun run typecheck`. Tests: `bun test` at the root. Build: `bun run build`.
- **Commits:** `git -c user.name="Manish Gupta" -c user.email=manishguptacpn@gmail.com commit -m "..."`.
  Use Conventional Commits with **no Co-authored-by or any other trailer**. One commit per
  task (or per step where a step says so) on `m5-relationships`. Never push.
- **UI:**
  - Copy: sentence case and plain verbs.
  - Reuse `buttonClass`, `Field`, `inputClass`, `Facts`, `ErrorLine`, `CopyButton`, M3's
    `Results` and `SqlEditor`, M4's `PreviewDialog`, `FailureDialog` and `LeaveGuard`, and
    the tokens `ink/chart/slate/rule/down/flag`.
  - Confirmations use native `<dialog>`.
  - Components are verified by browser screenshots. Pure logic goes in `*-model.ts` (or a
    named pure module) and is unit-tested.

## Review Focus

1. **Parameter values containing `'`, `\`, unicode or `;`**, under MySQL with and without
   `NO_BACKSLASH_ESCAPES` and PostgreSQL with both string modes, must run as the literal
   value and never split into extra statements.
   - Task 3: `quotes values with quotes, backslashes and semicolons in every mode`.
   - Task 6 integration: `round-trips a value with quotes and backslashes through a function`.
2. **PostgreSQL overloads.** Running `price(integer)` must never resolve to
   `price(integer, text)` or `price(bigint)`. Editing one overload must not silently create
   another.
   - Task 3: `casts each value to its parameter type`.
   - Task 6 integration: `runs the chosen overload` and
     `refuses a replace that changes the argument list`.
3. **Names with `/`, `%`, spaces, dots or quotes** in views, routines, schemas and databases
   survive URLs, the sidebar and the statements.
   - Task 7: `round-trips view and routine paths with awkward names`.
   - Task 3: `quotes identifiers with backticks and double quotes`.
4. **Read-only connections.** Procedures are refused, a function that writes fails and
   nothing persists, refresh is refused, and every definition preview and apply is refused.
   - Task 6: `enforces every read-only rule`.
5. **Large or odd schemas.** 400+ tables, self-referencing FKs, FKs into another PostgreSQL
   schema, and composite FKs must draw correctly or degrade as specified.
   - Task 10: `opens in focus mode above 80 tables and disables show all above 400`,
     `draws a self-reference as a loop`, `adds a ghost node for a cross-schema FK` and
     `labels a composite FK with every column pair`.

---

## M5a: views and routines

### Task 1: Every result set from a statement (spike first)

**Files:**

- Create `apps/server/scripts/spike-call-results.ts`.
- Modify:
  - `query/types.ts` (`SqlSession.execute` returns `SqlResult[]`).
  - `query/bun-session.ts`, `query/runner.ts` and `testing/fake-session.ts`.
  - `packages/shared/src/query.ts`.
  - `apps/web/src/features/sql/{Results.tsx,editor-model.ts}`.
- Tests: `query/runner.test.ts`, `apps/web/src/features/sql/editor-model.test.ts` and
  `engines/integration.test.ts`.

**Interfaces — Produces:**

- `SqlSession.execute(text: string): Promise<SqlResult[]>`. It returns at least one entry.
  A trailing empty OK packet after result sets (MySQL `CALL`) is dropped.
- `StatementOutcome` gains `resultSet: number` (0-based, 0 for single-result statements).
- `outcomeKey(outcome: StatementOutcome): string` in `editor-model.ts`
  (`"${index}.${resultSet}"`). The web keys and selects outcomes by it.

- [ ] **Step 1: Spike.**
  - Against a throwaway MySQL 8.4 and MariaDB 11 container, the script creates a procedure
    that does `SELECT 1 AS a; SELECT 2 AS b, 3 AS c;` and has an OUT parameter.
  - It runs `CALL p(@o)` on a reserved `Bun.SQL` connection, then `SELECT @o`, and prints
    what `.values()` (and `.raw()` if needed) returns.
  - It also runs a statement afterwards to prove the connection is still usable.
  - Record the result in the plan's Notes at the bottom.
  - If Bun exposes every result set, continue with `Bun.SQL`. If not, add `mysql2`, use it
    for MySQL `SqlSession`s only (`query/mysql2-session.ts`, `multipleStatements: false`,
    cancel stays `KILL QUERY` on a second connection), and keep `Bun.SQL` everywhere else.
  - Commit the script with `chore(server): spike CALL result sets`.
- [ ] **Step 2: Failing tests:**
  - `runner.test.ts`: `emits one outcome per result set`. A fake session returns two row
    results for one statement, giving outcomes `{index: 0, resultSet: 0}` and
    `{index: 0, resultSet: 1}`.
  - `counts a multi-result statement once in the summary`.
  - `editor-model.test.ts`: `outcomeKey separates result sets of one statement`.
  - Integration: `CALL returns every result set and the session stays usable` (MySQL,
    MariaDB).
- [ ] **Step 3:** Run the tests. Expected: FAIL.
- [ ] **Step 4:** Implement the session change, the runner mapping (each `SqlResult` →
  `toOutcome`, with the same `index`) and the web keying. Status lines say
  "Statement 1, result 2" when `resultSet > 0`.
- [ ] **Step 5:** Run `bun test`, `bun run typecheck` and the MySQL integration test.
  Expected: PASS. Commit `feat(server): return every result set of a statement`.

### Task 2: Shared contracts and routine-aware object lists

**Files:**

- Create `packages/shared/src/routines.ts` and `routines.test.ts`.
- Modify:
  - `packages/shared/src/{connections.ts,index.ts}`.
  - `apps/server/src/engines/{mysql.ts,postgres.ts}` (`objects()`), plus their tests.
  - `apps/web/src/features/explorer/{Sidebar.tsx,DatabaseOverview.tsx}`: labels only; links
    come in Task 7.

**Interfaces — Produces** (all exported from `@dpilot/shared`, each with a Zod schema named
`<camelCase>Schema`):

- **Object lists:**
  - `RoutineKind = "procedure" | "function"`.
  - `RoutineEntry = { name: string; args: string | null }`.
  - `ViewEntry = { name: string; materialized: boolean }`.
  - `ObjectGroups` becomes
    `{ tables: string[]; views: ViewEntry[]; procedures: RoutineEntry[]; functions: RoutineEntry[] }`.
  - `routineLabel(entry: RoutineEntry): string` gives `name` or `name(args)`.
- **References:**
  - `RoutineRef = { schema: string | null; kind: RoutineKind; name: string; args: string | null }`.
  - Views use M4's `TableRef`.
- **Routine details:**
  - `RoutineParam = { name: string | null; mode: "in" | "out" | "inout" | "variadic"; type: string; default: string | null }`.
  - `RoutineDetails = { ref; params: RoutineParam[]; returns: string | null; returnsSet: boolean; returnColumns: { name: string; type: string }[] | null; language: string; security: "definer" | "invoker"; deterministic: boolean | null; volatility: "immutable" | "stable" | "volatile" | null; dataAccess: string | null; comment: string; owner: string; definition: string | null; definitionNote: string | null; trigger: boolean; managedTrigger: boolean; version: string }`.
- **View details:**
  - `DependencyEntry = { kind: "table" | "view" | "materialized_view" | "function" | "procedure"; schema: string | null; name: string; args: string | null }`.
  - `ViewDetails = { ref: TableRef; materialized: boolean; populated: boolean | null; canRefreshConcurrently: boolean; columns: { name: string; type: string; nullable: boolean; comment: string }[]; definition: string; generated: boolean; dependencies: { uses: DependencyEntry[]; usedBy: DependencyEntry[] } | null; version: string }`.
- **Running and refreshing:**
  - `RoutineValue = { kind: "value"; text: string } | { kind: "null" } | { kind: "default" }`.
  - `RoutineStatementRequest = { routine: RoutineRef; values: RoutineValue[] }`. `values` is
    aligned to the routine's non-OUT parameters, in order.
  - `RoutineRunRequest = RoutineStatementRequest & { runId: uuid; tab: uuid; maxRows: 1..10000 }`.
  - `ViewRefreshRequest = { ref: TableRef; concurrently: boolean; runId: uuid; tab: uuid }`.
- **Editing definitions:**
  - `DefinitionKind = "view" | "materialized_view" | "procedure" | "function"`.
  - `DefinitionOpRequest = { op: "create" | "replace" | "drop"; kind: DefinitionKind; schema: string | null; name: string | null; args: string | null; text: string | null; version: string | null; confirmed: boolean }`.
  - It is refined so that `create` needs `text` and no name, `replace` needs `text`, `name`
    and `version`, and `drop` needs `name` and no `text`. Previews and applies return M4's
    `SchemaPreview` and `ApplyResult`.
- **Overview and print:**
  - `OverviewColumn = { name: string; type: string; nullable: boolean; default: string | null; comment: string; pk: number | null }`.
  - `OverviewTable = { schema: string | null; name: string; kind: "table" | "view" | "materialized_view"; comment: string; columns: OverviewColumn[]; indexes: { name: string; columns: string[]; unique: boolean; primary: boolean }[] }`.
  - `OverviewForeignKey = { name: string; schema: string | null; table: string; columns: string[]; refSchema: string | null; refTable: string; refColumns: string[]; onDelete: FkAction; onUpdate: FkAction }`.
  - `SchemaOverview = { db: string; schema: string | null; serverVersion: string; tables: OverviewTable[]; foreignKeys: OverviewForeignKey[]; version: string }`.
  - `RoutinesSummary = { views: { name: string; materialized: boolean; definition: string }[]; routines: { ref: RoutineRef; returns: string | null; comment: string; definition: string | null }[] }`.
- **Limits:** `M5_LIMITS = { overviewTables: 2000, overviewColumns: 50000, definitionBytes: 1_048_576, valueBytes: 65_536, params: 100, erdFocusAbove: 80, erdShowAllMax: 400, nodeColumns: 30 }`.

- [ ] **Step 1: Failing tests:**
  - `routines.test.ts`: `definition op requires text for create and replace and refuses it
    for drop`, `values over 64 KB are rejected`, and `routineLabel shows arguments only when
    present`.
  - Adapter unit tests (fake SQL): `lists PostgreSQL overloads separately with identity
    arguments`, `hides extension-owned functions` (the query filters
    `pg_depend.deptype = 'e'`), `flags materialized views`, and `MySQL routines have null
    args`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
  - PostgreSQL routines come from `pg_proc` with `prokind IN ('f','p')`,
    `pg_get_function_identity_arguments(oid)` as `args`, and the `NOT EXISTS` extension
    filter.
  - Sidebar and overview render `routineLabel` and a "materialized" marker.
- [ ] **Step 4:** Run `bun test` and `bun run typecheck`. Expected: PASS. Commit
  `feat(shared): routine, view and overview contracts`.

### Task 3: Routine call builder

**Files:** Create `apps/server/src/schema/routine-call.ts` and `routine-call.test.ts`.

**Interfaces:**

- Consumes `RoutineDetails`, `RoutineValue`, `LiteralMode`, `quoteLiteral` and `quoteIdent`.
- Produces `buildRoutineCall(details: RoutineDetails, values: RoutineValue[], ctx: { literal: LiteralMode; db: string }): string[]`.
  The caller joins the statements with `";\n"` for the runner and for display.
- Produces `buildRefresh(ref: TableRef, concurrently: boolean): string`.
- It throws `SchemaError("invalid_request")` when:
  - the value count doesn't match the non-OUT parameters;
  - `default` is used for a parameter without a default, or on MySQL;
  - a value comes after a `default` on MySQL, or there are more than 100 values.

- [ ] **Step 1: Failing tests** (exact strings):
  - MySQL procedure with IN `a int`, OUT `b int` and INOUT `c text`, values `5` and `x`:
    `SET @dpilot_out_2 = 'x'`, then ``CALL `shop`.`p`('5', @dpilot_out_1, @dpilot_out_2)``,
    then ``SELECT @dpilot_out_1 AS `b`, @dpilot_out_2 AS `c` ``.
  - MySQL function: ``SELECT `shop`.`f`('5') AS `result` ``.
  - PostgreSQL scalar function `public.price(integer)`:
    `SELECT "public"."price"('42'::integer) AS result`.
  - PostgreSQL set-returning or `TABLE` function: `SELECT * FROM "public"."f"(…)`.
  - PostgreSQL procedure with an OUT parameter: `CALL "s"."p"('1'::integer, NULL::text)`.
  - `casts each value to its parameter type`: casts use `quoteIdent` for user types, and
    array types like `text[]` are cast as written.
  - `uses named notation after the first default`: `f(a => '1'::integer)` once a parameter
    is left at its default, with later values named.
  - `NULL` values become `NULL::type` (PostgreSQL) or `NULL` (MySQL).
  - `quotes values with quotes, backslashes and semicolons in every mode`: `it's \ ok; --`
    under both MySQL modes and both PostgreSQL modes, with the expected text from M4's
    literal tests.
  - `quotes identifiers with backticks and double quotes`: names ``a`b`` and `a"b`.
  - `refuses a value count mismatch` and `refuses default on MySQL`.
  - `buildRefresh` with and without `CONCURRENTLY`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS. Commit
  `feat(server): build routine calls from parameter values`.

### Task 4: Definition check and definition DDL

**Files:** Create `apps/server/src/schema/{definition-check,definition-ddl}.ts` and
`definitions-pure.test.ts`.

**Interfaces:**

- Produces `checkDefinition(text: string, dialect: Dialect, expect: { kind: DefinitionKind; db: string; schema: string | null; same: { name: string } | null }): CheckedDefinition`.
  - `CheckedDefinition = { kind: DefinitionKind; name: string; orReplace: boolean; body: string }`.
  - It uses the shared `splitStatements` and tokenizer (`packages/shared/src/sql/`).
  - It throws `SchemaError("invalid_request")` with the spec's messages, including
    "Qualify the name as `<schema>.<name>`" on PostgreSQL.
  - The text may be at most 1 MB.
- Produces `buildDefinitionStatements(op: DefinitionOpRequest["op"], dialect: Dialect, input: { checked: CheckedDefinition | null; kind: DefinitionKind; schema: string | null; name: string; args: string | null }): { statements: string[]; destructive: boolean; destructiveReasons: string[]; warnings: string[]; atomic: boolean }`.
  - **Replace:**
    - Views: the text is normalised to `CREATE OR REPLACE VIEW`.
    - PostgreSQL routines: `CREATE OR REPLACE`.
    - MySQL routines: `DROP PROCEDURE|FUNCTION` then the create, destructive, with grant and
      failed-create warnings.
    - PostgreSQL materialized views: `DROP MATERIALIZED VIEW` then the create, atomic and
      destructive, with an index warning.
  - **Drop:** never `CASCADE`, and PostgreSQL routines carry `(args)`.

- [ ] **Step 1: Failing tests:**
  - Accept:
    - `CREATE VIEW shop.v AS SELECT 1` (MySQL, db `shop`).
    - `CREATE DEFINER=\`root\`@\`%\` SQL SECURITY INVOKER VIEW v AS …`.
    - A MySQL `CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END`, as one statement.
    - `CREATE OR REPLACE FUNCTION public.f(a int) RETURNS int LANGUAGE sql AS $$ SELECT a $$`.
    - `CREATE MATERIALIZED VIEW public.mv AS …`.
  - Reject:
    - Two statements.
    - A `CREATE TABLE`.
    - The wrong kind for `expect.kind`.
    - A different name when `same` is set.
    - A PostgreSQL unqualified name.
    - A name qualified with another schema or database.
    - Over 1 MB.
  - Builder:
    - Exact statements for each op × kind × dialect.
    - MySQL routine replace is destructive with two reasons.
    - Materialized view replace is atomic.
    - Drop of `public.price(integer)` is `DROP FUNCTION "public"."price"(integer)`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests. Expected: PASS. Commit
  `feat(server): check and build view and routine definitions`.

### Task 5: Routine and view catalog readers

**Files:**

- Create `apps/server/src/schema/{mysql-routines,postgres-routines}.ts`.
- Modify:
  - `schema/types.ts` (`SchemaAdapter`), `schema/version.ts`, and
    `schema/{mysql-schema,postgres-schema}.ts` (wire the readers in).
  - `testing/schema-fixtures.ts`.
- Test: `schema/routines.test.ts` (fake SQL) and `engines/integration.test.ts`.

**Interfaces — Produces:**

- `SchemaAdapter` gains:
  - `routine(db: string, ref: RoutineRef): Promise<RoutineDetails>`
  - `view(db: string, ref: TableRef): Promise<ViewDetails>`
  - `routineIdentities(db: string, schema: string, kind: RoutineKind, name: string): Promise<string[]>`
    (PostgreSQL identity argument lists; `[]` on MySQL)
  - `runDefinition(db: string, statements: string[], atomic: boolean, guard: { schema: string; kind: RoutineKind; name: string; args: string } | null): Promise<ApplyResult>`.
    On PostgreSQL with a guard it runs in one transaction. Before commit it compares
    `routineIdentities`, and if a new identity appeared it rolls back with
    `SchemaError("invalid_request", "This changes the argument list. Create it as new, then drop the old one.")`.
    Otherwise it behaves like `run`.
- `definitionVersion(parts: { kind: string; name: string; args: string | null; definition: string | null; signature: string }): Promise<string>`
  in `version.ts`, using the existing `canonicalJson`/`sha256Hex`.
- Missing objects throw `SchemaError("not_found")`.

- [ ] **Step 1: Failing tests:**
  - Fake SQL: `reads parameters with modes and defaults`.
  - `marks Dpilot trigger functions managed and other trigger functions as trigger`.
  - `a MySQL definition the user can't read gives definitionNote`: `SHOW CREATE` returns a
    null body, so `definition` is null and the note explains privileges.
  - `hides the dependencies tab on MariaDB` (`dependencies: null`).
  - `a PostgreSQL view definition is generated and labelled`.
  - Integration (MySQL, MariaDB, PostgreSQL):
    - `reads a procedure with IN, OUT and INOUT parameters`.
    - `reads two PostgreSQL overloads as separate routines`.
    - `reads view dependencies on PostgreSQL and MySQL 8.0.13+`.
    - `reports a materialized view's populated state and concurrent-refresh eligibility`.
    - `the version changes when the body changes`.
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement the catalog reads:
  - MySQL: `information_schema.ROUTINES`, `PARAMETERS`, `SHOW CREATE PROCEDURE|FUNCTION|VIEW`
    and `VIEW_TABLE_USAGE`/`VIEW_ROUTINE_USAGE` (gated on version and engine).
  - PostgreSQL: `pg_proc`, `pg_get_functiondef`, `pg_get_function_arguments`,
    `pg_get_viewdef(oid, true)`, `pg_matviews`, `pg_depend`/`pg_rewrite`, and
    `pg_index.indisunique` for concurrent refresh.
- [ ] **Step 4:** Run the unit tests and `DPILOT_INTEGRATION=1` integration tests. Expected:
  PASS. Commit `feat(server): read routines and views`.

### Task 6: Definitions service and routes

**Files:**

- Create `apps/server/src/schema/definitions-service.ts` (+ test) and
  `routes/definitions.ts` (+ test).
- Modify:
  - `app.ts` (mount at `/c`).
  - `testing/build-app.ts` and `cli/run.ts` (wiring).
  - `explorer/service.ts`: `invalidate(target, db)` exposes a hook so the overview cache
    added in Task 10 is dropped too. Task 6 adds the hook, with a test using a stub
    listener.

**Interfaces — Produces:**

- `DefinitionsService`:
  - `view(target, db, ref)`, `routine(target, db, ref)` and
    `routineStatement(target, db, req)` → `{ statements: string[] }`.
  - `routineRun(target, db, req)` → `QueryRun`, and `viewRefresh(target, db, req)` →
    `QueryRun`.
  - `definitionPreview(target, db, req)` → `SchemaPreview`, and
    `definitionApply(target, db, req)` → `ApplyResult`.
- Deps: `SchemaHost` (M4) and `QueryService`.
  - `routineRun` reads the details, builds the call, and calls
    `queryService.run(target, { runId, sql, database: db, tab, maxRows, confirmed: true })`.
  - On PostgreSQL the runner's session `search_path` is untouched: calls are
    schema-qualified.
- Routes under `/api/c/:target/db/:db/`:
  - GET `view` (`?schema&name`) and GET `routine` (`?schema&kind&name&args`).
  - POST `routine/statement`, `routine/run` and `view/refresh`.
  - POST `definitions/preview` and `definitions/apply`.
  - Refresh cancels through the existing `/query/:runId/cancel`.

- [ ] **Step 1: Failing tests** (fake adapter and fake query service):
  - `routine statement and run use identical text`.
  - `enforces every read-only rule`:
    - A procedure run gives `read_only` (from `refuseNonReads`).
    - A function run passes through, and the runner wraps it read-only.
    - Refresh gives `read_only`.
    - Definition preview and apply give `read_only` before the adapter is touched.
  - `replace rejects a stale version with 409 stale_design and runs nothing`.
  - `destructive replace needs confirmation and returns the statements`.
  - `apply invalidates object lists, completion and overview caches`.
  - `run of a trigger function is refused with invalid_request`.
  - Integration:
    - `runs the chosen overload`.
    - `refuses a replace that changes the argument list`.
    - `round-trips a value with quotes and backslashes through a function`.
    - `a writing function on a read-only connection fails and leaves no row`.
    - `cancels a slow refresh`, using `pg_sleep` in the view.
    - `create, replace and drop a view, function and procedure` (each engine).
- [ ] **Step 2:** Run the tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Errors map through the existing `SchemaError`/`DataError`
  handlers in `app.ts`.
- [ ] **Step 4:** Run `bun test`, the typecheck and the integration tests. Expected: PASS.
  Commit `feat(server): view and routine routes with run, refresh and edit`.

### Task 7: View and routine screens

**Files:**

- Create:
  - `apps/web/src/api/definitions.ts`.
  - `apps/web/src/features/routines/{ViewScreen,RoutineScreen,DefinitionTab,DependenciesTab}.tsx`.
- Modify:
  - `features/explorer/{paths.ts,paths.test.ts,Sidebar.tsx,DatabaseOverview.tsx}`.
  - `App.tsx`.

**Interfaces — Produces:**

- `paths.ts` path kinds and hrefs:
  - `view`, with `viewHref(target, db, schema, name, tab?: "data" | "columns" | "definition" | "dependencies")`.
  - `routine`, with `routineHref(target, db, schema, ref: RoutineRef, tab?: "details" | "definition" | "run")`.
    It uses `…/routine/:kind/:name` and `?args=`.
  - `definition-new`, with `newDefinitionHref(target, db, schema, kind)` at
    `…/definition/new/:kind`.
  - `definition-edit`, with `editDefinitionHref(target, db, schema, kind, name, args)` at
    `…/definition/edit/:kind/:name?args=`.
- `definitionRequests` and hooks: `useView`, `useRoutine`, `useRoutineStatement`,
  `useRoutineRun`, `useViewRefresh`, `useDefinitionPreview` and `useDefinitionApply`. Keys go
  under `explorerKeys`, so M4's invalidation reaches them.

- [ ] **Step 1: Failing test:** `paths.test.ts`:
  - `round-trips view and routine paths with awkward names`: `a/b`, `100%`, `my view`,
    `x.y`, `it's`, and `args` `integer, text`.
  - `parses definition paths`.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement the paths, API, screens and wiring:
  - The view screen keeps the existing Data grid as its first tab and adds Columns,
    Definition and Dependencies (hidden when `dependencies` is null).
  - The routine screen has Details and Definition. Run is a placeholder until Task 8, and
    hidden for trigger functions.
  - `DefinitionTab` shows read-only CodeMirror, copy, "Open in SQL editor", the
    `definitionNote`, and a "Generated by Dpilot" label.
  - The sidebar and database page link views and routines to these screens.
- [ ] **Step 4:** Run `bun test` and the typecheck. Take screenshots of a view and a routine
  on MySQL and PostgreSQL in `dpilot_m5_check`. Expected: PASS. Commit
  `feat(web): view and routine screens`.

### Task 8: Run form and materialized-view refresh

**Files:**

- Create `apps/web/src/features/routines/{RunForm.tsx,run-model.ts,run-model.test.ts}`.
- Modify `ViewScreen.tsx` and `RoutineScreen.tsx`.

**Interfaces — Produces:**

- `inputKind(type: string): "number" | "boolean" | "date" | "datetime" | "long-text" | "text"`.
- `RunDraft = { values: RoutineValue[] }`, with `initialDraft(details)` and
  `setValue(draft, i, value)`.
- `validateDraft(details, draft): string | null`. It checks sizes, numbers for numeric
  inputs, and `default` only where allowed.
- `rememberDraft(key: string, draft)` and `recallDraft(key)`, in `sessionStorage`, keyed by
  target, db and the routine ref.

- [ ] **Step 1: Failing tests:**
  - `inputKind maps int, numeric, bool, date, timestamp with time zone, text and unknown`.
  - `initial draft uses default for PostgreSQL parameters with defaults and empty text
    elsewhere`.
  - `validateDraft refuses default on MySQL and over-64 KB values`.
  - `remembered drafts survive a remount and are keyed per routine`.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement.
  - **Run form:**
    - One row per non-OUT parameter, with a NULL toggle and "use default".
    - OUT parameters are listed but not editable.
    - The statement preview line is debounced from `useRoutineStatement`.
    - Run calls `useRoutineRun` with a per-screen tab uuid. Esc or the Cancel button calls
      `/query/:runId/cancel`.
    - Results use M3's `Results`, and the procedure-on-read-only notice shows up front.
  - **Refresh button** (materialized views): it shows the statement, a CONCURRENTLY
    checkbox only when allowed, the "blocks reads" warning when not concurrent, cancel, and
    a disabled state on read-only connections.
- [ ] **Step 4:** Run the tests. Take screenshots of a MySQL procedure run with two result
  sets plus OUT values, a PostgreSQL overload run, and a cancelled refresh. Expected: PASS.
  Commit `feat(web): run routines with parameters and refresh materialized views`.

### Task 9: Definition editor (new, edit, drop)

**Files:**

- Create `apps/web/src/features/routines/{DefinitionEditor.tsx,templates.ts,templates.test.ts}`.
- Modify `App.tsx`, `Sidebar.tsx` (menus), `ViewScreen.tsx` and `RoutineScreen.tsx` (Edit
  and Drop actions).

**Interfaces — Produces:** `definitionTemplate(dialect: Dialect, kind: DefinitionKind, db: string, schema: string | null): string`.
PostgreSQL templates are schema-qualified. MySQL templates use `BEGIN … END` with no
`DELIMITER`.

- [ ] **Step 1: Failing test:** `templates.test.ts`:
  - `every template passes checkDefinition for its dialect and kind`. Import
    `checkDefinition` from the server, as M4's web tests import server types.
  - `PostgreSQL templates are qualified with the open schema`.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement.
  - The editor screen is a CodeMirror editor with Preview and Discard, guarded by
    `LeaveGuard`.
  - Preview opens M4's `PreviewDialog`, with a red Apply listing the destructive reasons.
  - A stale version offers reload. A partial MySQL failure uses `FailureDialog`.
  - Drop uses a native `<dialog>` that names the object (with args).
  - Menus:
    - "New view" and "New function" on databases and schemas.
    - "New procedure" on MySQL, MariaDB and PostgreSQL 11+ (from `info().version`).
    - Edit and Drop on views and routines.
    - All of them are hidden on read-only connections.
- [ ] **Step 4:** Run the tests. Take screenshots of creating, editing and dropping a
  function on each engine, and a refused PostgreSQL argument change. Expected: PASS. Commit
  `feat(web): create, edit and drop views and routines`.

## M5b: relationships

### Task 10: Overview readers, routes and the diagram model

**Files:**

- Create:
  - `apps/server/src/schema/{mysql-overview,postgres-overview}.ts` and `overview.test.ts`.
  - `apps/web/src/features/erd/{erd-model.ts,erd-model.test.ts}`.
- Modify:
  - `schema/types.ts`: `overview(db, schema)` and
    `routinesSummary(db, schema, bodies: boolean)`.
  - `definitions-service.ts` and `routes/definitions.ts`: GET `overview` and
    `routines-summary`, with a 30 s cache keyed by target, db and schema, dropped on
    invalidate.
  - `api/definitions.ts`.

**Interfaces — Produces:**

- Server: `overview` answers `unsupported` past `M5_LIMITS`. It uses a fixed number of
  queries (tables, columns, indexes, FKs), never one per table. `version` is
  `sha256Hex(canonicalJson(...))` of everything else (export `overviewVersion` from
  `version.ts`).
- Web `erd-model.ts`:
  - `ErdNode = { id: string; table: OverviewTable; ghost: boolean; hiddenNeighbours: number; columnsShown: number }`.
  - `ErdEdge = { id: string; from: string; to: string; label: string; self: boolean }`.
  - `buildGraph(overview, options: { showViews: boolean; visible: ReadonlySet<string> | null }): { nodes: ErdNode[]; edges: ErdEdge[] }`.
    `visible: null` means all.
  - `initialMode(overview): "all" | "focus"` and `canShowAll(overview): boolean`.
  - `neighbours(overview, id): string[]`, `expand(visible, overview, id): Set<string>`,
    `highlight(graph, id): { nodes: Set<string>; edges: Set<string> }` and
    `mostConnected(overview, n: number): string[]`.
  - The node id is `schema.table`, or `table` on MySQL.

- [ ] **Step 1: Failing tests:**
  - Server, fake SQL: `reads columns, keys and comments in a fixed number of queries`
    (asserts the query count stays the same for 1 and 50 tables), `answers unsupported past
    2,000 tables`, and `routines summary omits bodies unless asked`.
  - Integration: `the overview matches M4's per-table designs on the fixture schema`.
  - Web `erd-model`:
    - `draws one edge per FK`.
    - `labels a composite FK with every column pair`.
    - `draws a self-reference as a loop`.
    - `adds a ghost node for a cross-schema FK`.
    - `opens in focus mode above 80 tables and disables show all above 400`.
    - `expand adds only direct neighbours`.
    - `hiddenNeighbours counts the rest`.
    - `caps shown columns at 30`.
    - `views are hidden unless showViews`.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run the tests and integration tests. Expected: PASS. Commit
  `feat: schema overview and diagram model`.

### Task 11: ER diagram screen

**Files:**

- Create `apps/web/src/features/erd/{ErdScreen.tsx,TableNode.tsx,layout.worker.ts,layout.ts,export.ts,export.test.ts}`.
- Modify `paths.ts` (`erd` kind and `erdHref`), `App.tsx` (lazy route),
  `Sidebar.tsx`/`DatabaseOverview.tsx` ("Diagram"), and `apps/web/package.json`.

**Interfaces — Produces:**

- `layout(graph): Promise<Map<string, { x: number; y: number }>>`, which posts to the
  worker. It uses ELK `layered`, direction `RIGHT`, and orthogonal edge routing.
- `pngPixelRatio(width: number, height: number): number`, export-only. It starts at 2 and
  is lowered so that each side is ≤ 16,384 px and the area is ≤ 100,000,000 px. When the
  result is < 1, the PNG menu item shows "large diagram, SVG recommended".
- `exportFileName(db, schema, ext)`.

- [ ] **Step 1: Failing tests:** `export.test.ts`:
  - `pngPixelRatio keeps 2 for small diagrams and lowers it past the side and area caps`.
  - `exportFileName includes the schema only when set`.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Install `@xyflow/react`, `elkjs` and `html-to-image`. Implement the screen:
  - Table nodes with key and FK markers, "+N more", and a "+N" neighbour badge.
  - Hover and selected edge labels, ghost nodes, and the "Show views" toggle.
  - Search, minimap, zoom, "Re-layout", "Focus on selection" and "Show all" (disabled with
    a count over 400).
  - Double-click opens the table.
  - Export of the fitted bounds with the name and date stamp.
  - The route is `React.lazy`, so React Flow and ELK are in their own chunk.
- [ ] **Step 4:** Run the tests and `bun run build`, and confirm in the build output that
  `elkjs` is not in the main chunk. Take screenshots:
  - a small schema (full view) and the ~100-table fixture (focus mode, expand);
  - a PostgreSQL cross-schema FK;
  - PNG and SVG exports.

  Expected: PASS. Commit `feat(web): ER diagram`.

### Task 12: Schema print, Markdown, and docs

**Files:**

- Create `apps/web/src/features/print/{SchemaPrint.tsx,print.css,markdown.ts,markdown.test.ts}`.
- Modify:
  - `paths.ts` (`print` kind and `printHref`), `App.tsx`, and
    `Sidebar.tsx`/`DatabaseOverview.tsx` ("Print schema").
  - `README.md` and `docs/PLAN.md` (mark M5 done with its deviations; M6 next).

**Interfaces — Produces:**
`schemaMarkdown(input: { target: string; overview: SchemaOverview; summary: RoutinesSummary; generatedAt: Date; bodies: boolean }): string`.

- [ ] **Step 1: Failing test:** `markdown.test.ts`:
  - `renders the fixture exactly`: a two-table fixture with one FK, one view and one
    function; the expected text is inline in the test.
  - `escapes pipes and backticks in names and comments`.
  - `includes routine bodies only when asked`.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement.
  - The print page follows the spec's order: header, contents, tables, views, routines.
  - It has an "Include routine bodies" toggle.
  - "Print / Save as PDF" calls `window.print()`, and "Download Markdown" downloads the
    `.md` file.
  - `@media print` hides the app chrome and avoids breaks inside table sections.
- [ ] **Step 4:** Run the tests. Take screenshots of the page and the browser print preview
  on MySQL and PostgreSQL. Update `README.md` ("What you can do" for M5, with the limits) and
  `docs/PLAN.md`. Run `bun test`, `bun run typecheck`,
  `bunx biome check apps packages scripts docs` and `bun run compile`. Expected: PASS. Drop
  `dpilot_m5_check`. Commit `feat(web): schema print` and `docs: M5 relationships and routines`.

## Notes

- Task 1 spike result: Bun.SQL (reserved connection, `.values()`) exposes every result set of
  a MySQL 8.4 and MariaDB 11 `CALL`. The result is an outer array of per-set arrays, each with
  its own `columns`, followed by an empty trailing OK-packet entry; the outer array has no
  `columns` (a single-result statement always has one). `SELECT @o` after the `CALL` returns
  the OUT value and the reserved connection stays usable. So Bun.SQL stays and `mysql2` is not
  added; `toSqlResults` in `engines/bun-sql.ts` maps this shape and drops the trailing entry.
