# M5 Relationships & routines — design

Date: 2026-12-05 · Branch: `m5-relationships` · Builds on M4 (schema management)

## Intent

M4 lets people shape one table at a time. M5 is about **understanding a database**, usually
one someone else built: seeing how its tables relate, reading the code that lives in it,
and running that code. The ER diagram and the schema print answer "what is in here and how
does it connect". View, procedure and function screens answer "what does this do", and a
run form answers "what does it return for these inputs". Editing routines and views is
included, but it is lighter than M4's designer, because the main audience **reads and
runs** routines rather than writing them.

Success: someone connects to an unfamiliar MySQL or PostgreSQL database and, without
writing SQL, can find the central tables, follow their foreign keys, read a stored
procedure's source and run it with their own parameter values.

## Goals

- **ER diagram** for a MySQL/MariaDB database or a PostgreSQL schema. It is read-only and
  auto-laid-out with React Flow + ELK. You can pan, zoom, drag, search, highlight a table's
  neighbours, open a table, and export PNG or SVG. Large databases start in focus mode
  (one table, expand outward).
- **Schema print:** a printable, read-only document of a database or schema: tables (columns,
  keys, indexes, references in and out, comments), then views and routines. It is printed
  with the browser ("Save as PDF") or downloaded as Markdown.
- **Views:** their own screen with Data (existing grid), Columns, Definition and, where the
  engine reports it, Dependencies. PostgreSQL materialized views can be refreshed.
- **Procedures and functions:** their own screen with Details (parameters, return type,
  language, security, deterministic, comment), Definition and Run. PostgreSQL overloads are
  separate objects.
- **Run with parameters:** a form per parameter with a NULL toggle. It shows the exact
  statement the server will run, then runs it through the M3 query runner: same result grids,
  cancel and history.
- **Light editing:** create, edit (as source text) and drop views, procedures and functions.
  Every change is previewed and applied with M4's preview/apply flow.

## Non-goals

- SQLite (still deferred). MongoDB/Redis (M8).
- Editing the diagram (drawing relationships). Saving diagram layouts. Diagrams across
  several databases.
- MySQL events, PostgreSQL aggregates, window functions, sequences, domains, types,
  operators, casts and extensions. These are not listed or edited.
- A structured form for routine parameters or bodies. The source text is the editor.
- Debugging or stepping through routines. Routine-level privileges (M7).
- Dumps or backups of routines and views (M6). The schema print is documentation, not a
  restore source.
- Renaming views or routines. A rename is "create the new one, then drop the old one".

## Anti-goals

- **A diagram that lies.** Every line is a real foreign key read from the catalog. Inferred
  relationships (for example "`customer_id` probably points at `customers`") are never drawn.
- **Running a statement other than the one shown** in the run form or the preview.
- **A read-only connection that changes data** through a routine. That is why procedures are
  refused on read-only connections (below).
- **An unreadable tangle.** A 400-table database drawn all at once with crossing lines
  helps nobody, so large databases start in focus mode.
- **Silently losing something on edit.** When an edit is a drop then a create (MySQL
  routines, PostgreSQL materialized views), the preview says what is lost: grants on the
  routine, or the materialized data and its indexes.

## Approaches considered

**Diagram rendering:**

1. **React Flow with ELK layout (chosen).** This was already named in `PLAN.md`. Pan, zoom,
   drag, selection and custom table nodes come with the library. ELK's layered layout with
   orthogonal edge routing gives tidy lines in databases with many relationships. The cost
   is weight: `elkjs` is about 1 MB. It is loaded only on the diagram route and lays out in
   a web worker, so the rest of the app is unaffected. PNG/SVG export needs a small helper
   (`html-to-image`).
2. **Hand-built SVG with dagre layout.** It is small, and SVG export is free. But pan, zoom,
   drag and hit-testing would all be hand-written, and dagre's edges get messy in databases
   with many relationships.
3. **Server-rendered Mermaid/Graphviz.** It is the least code and shareable as text. But it
   is a static picture, with no neighbour highlighting or focus mode, which works against
   "understand a database".

**Where the diagram and print get their data** _(Dpilot's call)_: one new `overview`
request that reads every table, column and key of a database or schema in a few catalog
queries. Calling M4's per-table `design` endpoint hundreds of times would be far slower.

**Running a routine** _(Dpilot's call)_: the browser sends the routine's identity and the
parameter values, never SQL text. The server builds the statement and runs it through the
M3 runner. Values are written as **dialect-quoted literals**, using M4's `literals.ts`
(`sql_mode`- and `standard_conforming_strings`-aware), not as bound parameters. That way:

- the statement the user sees is byte-for-byte the statement that runs and is recorded in
  history;
- it goes through the existing runner (cancel, multiple result sets from `CALL`, read-only
  transaction) unchanged, because the runner executes text;
- MySQL `OUT` parameters need session variables (`@dpilot_out_1`), which can't be bound
  anyway.

**Editing routines and views** _(Dpilot's call)_: the user edits the full `CREATE` statement
as text, and it goes through preview/apply. M4's anti-goal "the browser never sends DDL text"
was about generated table DDL. Routine source is code the user writes on purpose, which is
the same trust as the SQL editor and trigger bodies. The server still checks the text's
shape (below) and shows the preview.

## Design

### Identifying objects

- `ObjectGroups` changes:
  - `procedures` and `functions` become `RoutineEntry[]`:
    `{ name, args: string | null }`. `args` is PostgreSQL's
    `pg_get_function_identity_arguments` (for example `integer, text`). It is `null` on
    MySQL, where names are unique per kind.
  - `views` become `ViewEntry[]`: `{ name, materialized: boolean }`.
- A routine is identified by `{ schema, kind: "procedure" | "function", name, args }`. The
  sidebar and database page label overloads `price(integer)` and `price(integer, text)`.
  The routine is looked up by name and identity arguments, never by OID, so URLs survive a
  `CREATE OR REPLACE`.
- PostgreSQL lists `prokind` `f` and `p` only. Functions owned by an extension
  (`pg_depend` with `deptype = 'e'`) are hidden. Dpilot's own `dpilot_trg_*` trigger
  functions are listed, marked "trigger function (managed by Dpilot)", read-only, and their
  Run tab is hidden. Other `RETURNS trigger` functions are listed with Run hidden.
- MySQL lists `information_schema.ROUTINES` for the database.

### ER diagram

- **Route:** `…/db/:db[/schema/:schema]/erd`, opened from the database or schema menu and
  the database page ("Diagram").
- **Data:** `GET /api/c/:target/db/:db/overview?schema=` returns:
  - tables (and views, flagged) with columns (name, type text, nullable, primary key
    position, comment);
  - foreign keys (name, columns, referenced schema/table/columns, on delete/update);
  - indexes (name, columns, unique), and table comments;
  - a `version` (hash) so the diagram and print can say "changed since opened" on refetch.
  It uses a fixed number of catalog queries per database, never one per table.
- **Nodes:** one per table: a header with the name, then columns with a key marker for
  primary key columns and an arrow marker for FK columns. Views appear only when "Show views"
  is ticked (off by default), with a distinct header style and no edges. A node lists up to
  30 columns, then "+N more" (click to expand).
- **Edges:** one per foreign key, from the FK columns to the referenced table. The label
  shows the column pairs when hovered or selected. A self-reference loops back to its own
  node. A PostgreSQL FK into another schema points at a faded "ghost" node labelled
  `schema.table`, which is not expanded.
- **Layout:** ELK `layered`, direction right, orthogonal routing, run in a web worker. A
  "Re-layout" button resets dragged positions. Positions are not saved.
- **Interaction:**
  - Clicking a table highlights it, its edges and its direct neighbours, and dims the rest.
  - A search box (by table name) centres and selects a table.
  - Double-click opens the table screen (M4).
  - A minimap and zoom controls are shown.
- **Focus mode (large databases):**
  - Above 80 tables _(Dpilot's call)_ the diagram opens empty with the search box and a list
    of the tables with the most FK links. Picking one shows it with its direct neighbours.
  - Each node shows a "+N" badge for unshown neighbours. Clicking the badge adds them.
  - "Show all" is offered with the table count. It is disabled above 400 tables, where
    layout becomes unusable.
  - Below 80 tables, the full diagram opens directly. Focus mode is available there too,
    through a "Focus on selection" action.
- **Export** _(Dpilot's call)_: of every node currently on the diagram, fitted to their
  bounds, not just the visible viewport. It uses `html-to-image`, with the database/schema
  name and date in the corner. The file name is `<db>[-<schema>]-erd.<ext>`.
  - **SVG** has no size limit.
  - **PNG** uses a 2× pixel ratio, lowered as needed to stay within 16,384 px per side and
    about 100 megapixels, so it stays under browser canvas limits. When the ratio has to drop
    below 1×, the PNG menu item says "large diagram, SVG recommended".

### Schema print

- **Route:** `…/db/:db[/schema/:schema]/print`, a plain document page with the app chrome
  hidden under `@media print`. It is built from the same `overview` data, plus a separate
  `GET …/routines-summary` (each view's definition, and each routine's signature, return type
  and comment, without bodies).
- **Content, in order:**
  1. Header: target label, server version, database/schema, date generated.
  2. Table of contents.
  3. One section per table: comment, a columns table (name, type, nullable, default,
     comment, key markers), indexes, outgoing FKs and incoming FKs.
  4. Views with their definitions.
  5. Routines with signature, return type and comment. Bodies appear only when "Include
     routine bodies" is ticked, because bodies can be long.
- **Output:** "Print / Save as PDF" calls `window.print()`. The print stylesheet avoids
  breaking a table section across pages where it fits on one. "Download Markdown" produces
  the same content as `<db>[-<schema>]-schema.md`, assembled in the browser.
- The diagram is not embedded in the print _(Dpilot's call)_. Large diagrams don't fit a
  page, and the ERD export covers it.

### Views

- **Route:** `…/view/:name` (beside `…/table/:name`). Views stop opening the table screen.
- **Tabs:** Data (the existing M3 grid, read-only as today) · Columns (name, type, nullable,
  comment) · Definition · Dependencies (only when the engine provides it).
- **Definition:** read-only CodeMirror with copy and "Open in SQL editor".
  - MySQL: `SHOW CREATE VIEW`.
  - PostgreSQL: `CREATE [MATERIALIZED] VIEW … AS` + `pg_get_viewdef(oid, true)`, plus
    `WITH … CHECK OPTION` and options from `reloptions`. It is labelled "Generated by Dpilot".
- **Dependencies:**
  - PostgreSQL: "uses" (tables, views and functions via `pg_depend`/`pg_rewrite`) and
    "used by" (views that depend on it).
  - MySQL 8.0.13+: `information_schema.VIEW_TABLE_USAGE` and `VIEW_ROUTINE_USAGE`.
  - MariaDB and older MySQL: the tab is hidden.
- **Materialized views (PostgreSQL):** the header shows whether the view is populated. A
  "Refresh" action runs `REFRESH MATERIALIZED VIEW`. `CONCURRENTLY` is offered only when it
  has a unique index and is populated. It is refused on read-only connections.
  - A refresh can run for minutes and holds locks, so it is cancellable _(Dpilot's call)_. It
    runs through the query runner like a routine run, not through M4's apply path, which has
    no cancel.
  - The statement is shown first, then run with Esc to cancel.
  - A non-concurrent refresh warns that it blocks reads of the view while it runs.

### Procedures and functions

- **Route:** `…/routine/:kind/:name` with `?args=` on PostgreSQL (URL-encoded identity
  arguments).
- **Tabs:** Details · Definition · Run. Run is hidden for trigger functions.
- **Details:**
  - Parameters: name, mode (IN/OUT/INOUT/VARIADIC), type, default (PostgreSQL).
  - Return type, or `SETOF`/`TABLE(…)` columns. Language. Security definer or invoker.
    Deterministic (MySQL) or volatility (PostgreSQL). SQL data access (MySQL). Comment.
    Definer/owner.
- **Definition:**
  - MySQL: `SHOW CREATE PROCEDURE|FUNCTION`. It needs privileges. When the body comes back
    null (the user lacks rights), the tab says so rather than showing an empty body.
  - PostgreSQL: `pg_get_functiondef(oid)`.

### Running a routine

- **Form:** one row per IN/INOUT parameter, with a type-aware input (text area for long
  text, number, date, boolean toggle) and a NULL toggle. PostgreSQL parameters with defaults
  can be left out ("use default"). OUT parameters are listed, not editable. Values are kept
  per routine for the browser session, so re-running is quick.
- **Preview line:** the server builds the statement from `{ routine, values }` and returns
  it. The form shows it, and Run sends the same `{ routine, values }`. The server rebuilds
  the identical text and runs it.
- **Statements built:**
  - MySQL procedure: `CALL db.proc(lit, …, @dpilot_out_1, …)`, then
    `SELECT @dpilot_out_1 AS \`name\`, …` when there are OUT/INOUT parameters (INOUT ones
    are first set with `SET @dpilot_out_n = lit`).
  - MySQL function: `SELECT db.fn(lit, …) AS \`result\``.
  - PostgreSQL function: `SELECT * FROM schema.fn(…)` for set-returning and `TABLE`/OUT
    functions, otherwise `SELECT schema.fn(…) AS result`.
  - PostgreSQL procedure: `CALL schema.proc(…)`, with `NULL::type` for OUT arguments. PG 14+
    returns OUT values as a row.
  - Each PostgreSQL literal is cast to its parameter's type (`'42'::integer`), so overload
    resolution picks this routine. Parameters left at their default use named notation
    (`p => value`) for the rest.
- **Execution:** through `QueryService.run` with a routine-screen tab id (one session per
  open routine screen, swept like editor tabs), `confirmed: true`, and the usual 10,000-row
  cap. Results render with M3's `Results` component. Each result set from a `CALL` gets its
  own grid, and the OUT row comes last. History records the statement like any editor run.
  Esc cancels.
- **Multiple result sets (first task of the plan)** _(Dpilot's call)_:
  - Today `SqlSession.execute` returns one `SqlResult`, and nothing handles a `CALL` that
    returns several result sets.
  - The plan starts with a spike: does Bun's MySQL client expose every result set of a
    `CALL`, and does the pinned connection stay usable afterwards?
  - Either way, `SqlResult` becomes a list of result sets per statement, and the runner turns
    each into its own outcome. This also benefits `CALL` in the SQL editor.
  - If Bun can't do it, MySQL sessions switch to `mysql2` behind the same `SqlSession`
    interface, as `PLAN.md` already allows ("Fallback: `pg` / `mysql2` if gaps found"). Cancel
    keeps using `KILL QUERY` on a separate connection.
  - Showing only the first result set is not acceptable: procedures that return several
    result sets are a core case for reading and running.
- **Read-only connections:**
  - Functions run inside the runner's read-only, rolled-back transaction.
  - Procedures are refused with `read_only`, because a procedure can `COMMIT` (PostgreSQL)
    or run DDL that implicitly commits (MySQL), which would escape the transaction. The Run
    tab says this up front.
- **No confirmation step** _(Dpilot's call)_: the user already sees the exact statement, and
  routines are opaque, so M3's destructive classifier can't judge them.

### Editing views and routines

- **New:** "New view / procedure / function" in the database or schema menu opens the
  editor with a template for the engine. MySQL templates use a `BEGIN … END` body and no
  `DELIMITER`, as in M4 triggers.
- **Edit:** opens the current definition as editable text in a full editor screen, with
  Preview and Discard. Leaving with changes asks first (M4's `LeaveGuard`).
- **Server checks** before preview (`invalid_request` otherwise):
  - The text is exactly one statement (shared splitter).
  - It is a `CREATE [OR REPLACE] [DEFINER=…] [ALGORITHM=…] [SQL SECURITY …] VIEW |
    PROCEDURE | FUNCTION`, or `CREATE [MATERIALIZED] VIEW`, of the expected kind (shared
    tokenizer).
  - When editing, it names the same object. For PostgreSQL routines that includes the same
    identity arguments. Otherwise the message says "Create it as new, then drop the old one".
  - The object is created in the open database/schema. A schema-qualified name for a
    different schema is refused.
  - **PostgreSQL names must be schema-qualified** _(Dpilot's call)_, and the schema must be
    the open one. Otherwise the statement would land in the first schema on `search_path`.
    - Dpilot never rewrites the text and never changes `search_path`. Changing it would also
      change how names inside a view or SQL-standard function body resolve, so the result
      could differ from running the same text in the SQL editor.
    - Templates are prefilled with the qualified name, and `pg_get_functiondef` and Dpilot's
      generated view definitions are already qualified, so editing rarely trips this.
    - An unqualified name fails with "Qualify the name as `<schema>.<name>`".
  - On MySQL a qualified name must name the open database, and an unqualified one lands
    there already.
- **Statements per engine:**
  - View, both engines: `CREATE OR REPLACE VIEW` (the text is normalised to `OR REPLACE`
    when editing).
  - PostgreSQL routine: `CREATE OR REPLACE`. If the engine refuses (changed return type,
    renamed parameters), its message is shown with a hint to drop and recreate.
  - MySQL routine: `DROP PROCEDURE|FUNCTION`, then the `CREATE`. This is destructive. The
    preview warns that grants on the routine are lost and that a failed create leaves it
    dropped, and failure reporting is M4's partial-failure reply. `DEFINER` clauses are
    kept as written. If the user lacks the privilege to set another definer, the engine's
    error is shown.
  - PostgreSQL materialized view: `DROP MATERIALIZED VIEW`, then `CREATE MATERIALIZED VIEW`,
    in one transaction. This is destructive, and the preview warns that its indexes are
    dropped and must be recreated, and that data is re-materialised.
  - Drop: `DROP VIEW | MATERIALIZED VIEW | PROCEDURE | FUNCTION` (with identity arguments on
    PostgreSQL), never `CASCADE`. Dependants block it with the engine's message.
- **Staleness:** each definition carries a `version` (hash of its definition text and
  signature). Apply carries the version, and a mismatch is 409 `stale_design`, as in M4.
- **Read-only connections:** no editing. The server refuses with `read_only`.
- After apply, the explorer invalidates the object list, the completion cache and the
  `overview` cache for that database.

### Server shape

- `apps/server/src/schema/`:
  - `overview.ts`: catalog readers per dialect for the overview.
  - `routines.ts`: list, read, definition and dependencies, per dialect.
  - `routine-call.ts`: pure. `(routine, values, literalMode) → statements`.
  - `definition-check.ts`: pure. Text → `{ kind, name, args?, materialized }` or an error.
  - `definition-ddl.ts`: pure. Builds the statements for create, replace, drop and refresh.
  - These extend `SchemaAdapter` and the schema service. They don't add a new adapter
    family.
- **Routes** under `/api/c/:target/db/:db/`:
  - `overview` (GET; `?schema`).
  - `routines-summary` (GET; `?schema`).
  - `view` (GET; `?schema&name`): details, columns, definition, dependencies, version.
  - `routine` (GET; `?schema&kind&name&args`): details, parameters, definition, version.
  - `routine/statement` (POST `{ routine, values }`): returns `{ statements }` for the form's
    preview line.
  - `routine/run` (POST `{ routine, values, runId, tab, maxRows }`): returns a `QueryRun`, as
    `/query`.
  - `definitions/preview` and `definitions/apply` (POST
    `{ op: create | replace | drop, kind, ref, text?, version?, confirmed }`).
  - `view/refresh` (POST `{ ref, concurrently, runId, tab }`): returns a `QueryRun`, and is
    cancellable through `/query/:runId/cancel`.
- **Errors:** reuse `SchemaError` codes, plus `DataError("read_only")` for refused
  procedure runs. No new codes.

### Web shape

- `features/erd/`:
  - `ErdScreen` and `TableNode`.
  - `erd-model.ts`: pure. Overview → nodes/edges, the focus-mode neighbour expansion, and
    the highlight sets.
  - `layout.worker.ts`: ELK in a web worker.
  - `export.ts`.
  - The route is lazy-loaded so React Flow and ELK stay out of the main bundle.
- `features/print/`:
  - `SchemaPrint` and `print.css`.
  - `markdown.ts`: pure. Overview → Markdown.
- `features/routines/`:
  - `ViewScreen`, `RoutineScreen`, `RunForm` and `DefinitionEditor`.
  - `run-model.ts`: pure. Parameter inputs → values, and validation.
- **Sidebar:**
  - Views and routines link to their new screens, with overload labels and a materialized
    marker.
  - Database/schema menus gain "Diagram", "Print schema", "New view", "New procedure"
    (MySQL, PostgreSQL 11+) and "New function". Items menus gain "Edit" and "Drop".
- `paths.ts` gains `erd`, `print`, `view` and `routine` path kinds and hrefs.
- New dependencies: `@xyflow/react`, `elkjs` and `html-to-image`.

## Limits

- Overview: at most 2,000 tables and 50,000 columns per database/schema. Beyond that it
  answers `unsupported` with a reason, and the diagram and print say so.
- Diagram: full view up to 400 tables. Focus mode by default above 80. 30 columns per node
  before "+N more".
- Definition text: 1 MB per view/routine. Run values: 64 KB each, 100 parameters.
- Run results: M3's caps (10,000 rows, first and last 50 outcomes).

## Testing

- **Unit:**
  - `erd-model`: edges from FKs, self-references, cross-schema ghost nodes, neighbour
    expansion, highlight sets, the 80/400 thresholds.
  - `markdown`: exact output for a small fixture.
  - `routine-call`: exact statements per dialect (OUT/INOUT handling, casts, defaults with
    named notation, NULLs, literal quoting under both MySQL modes and both PostgreSQL string
    modes).
  - `definition-check`: accepting and rejecting cases (two statements, wrong kind, wrong
    name, other schema, changed PostgreSQL arguments).
  - `definition-ddl`: exact statements and destructive flags.
  - `run-model`.
- **Integration** (`DPILOT_INTEGRATION=1`, MySQL, MariaDB, PostgreSQL):
  - Overview matches M4's per-table designs on a fixture schema.
  - Overloads are listed separately.
  - Run a procedure with IN/OUT/INOUT parameters and two result sets; run a set-returning
    function.
  - On a read-only connection, a function that writes fails and a procedure is refused.
  - Create, edit and drop a view, function and procedure.
  - A stale version gives 409.
  - Refresh a materialized view, and cancel a slow refresh (`pg_sleep` in the view's query).
  - An unqualified PostgreSQL `CREATE VIEW` is refused.
- **Browser:**
  - The diagram, focus mode, export, print preview and a routine run on MySQL and
    PostgreSQL.
  - Uses the scratch database `dpilot_m5_check` only, dropped afterwards. It has a fixture
    of about 100 tables to exercise focus mode.

## Left to the builder

The exact catalog queries, node and edge styling, ELK option values, input widgets per
type, the Markdown layout details, template texts, and warning wording.
