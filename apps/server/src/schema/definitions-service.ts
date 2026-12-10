import {
  type ApplyResult,
  type DefinitionKind,
  type DefinitionOpRequest,
  type Dialect,
  type EngineId,
  type QueryRun,
  type RoutineDetails,
  type RoutineRef,
  type RoutineRunRequest,
  type RoutineStatementRequest,
  type RoutinesSummary,
  type SchemaOverview,
  type SchemaPreview,
  splitStatements,
  type TableRef,
  type TargetId,
  type ViewDetails,
  type ViewRefreshRequest,
} from "@dpilot/shared";
import type { AdapterContext } from "../engines/types.ts";
import type { Explorer } from "../explorer/types.ts";
import { refuseNonReads } from "../query/runner.ts";
import type { QueryService } from "../query/types.ts";
import { type CheckedDefinition, checkDefinition } from "./definition-check.ts";
import { buildDefinitionStatements, type DefinitionStatements } from "./definition-ddl.ts";
import { buildRefresh, buildRoutineCall } from "./routine-call.ts";
import { dialectOf, type SchemaHost } from "./service.ts";
import { type DefinitionGuard, type SchemaAdapter, SchemaError } from "./types.ts";

export interface DefinitionsService {
  view(target: TargetId, db: string, ref: TableRef): Promise<ViewDetails>;
  routine(target: TargetId, db: string, ref: RoutineRef): Promise<RoutineDetails>;
  /** The statements a run with these values sends, for the form's preview line. */
  routineStatement(
    target: TargetId,
    db: string,
    request: RoutineStatementRequest,
  ): Promise<{ statements: string[] }>;
  routineRun(target: TargetId, db: string, request: RoutineRunRequest): Promise<QueryRun>;
  viewRefresh(target: TargetId, db: string, request: ViewRefreshRequest): Promise<QueryRun>;
  definitionPreview(
    target: TargetId,
    db: string,
    request: DefinitionOpRequest,
  ): Promise<SchemaPreview>;
  definitionApply(target: TargetId, db: string, request: DefinitionOpRequest): Promise<ApplyResult>;
  /** Cached for 30 s per target, database and schema; a change to the database drops it. */
  overview(target: TargetId, db: string, schema: string | null): Promise<SchemaOverview>;
  routinesSummary(
    target: TargetId,
    db: string,
    schema: string | null,
    bodies: boolean,
  ): Promise<RoutinesSummary>;
}

/** The explorer, as the definitions service uses it: its caches follow the explorer's. */
export type DefinitionsHost = SchemaHost & Pick<Explorer, "onInvalidate" | "onForget">;

export interface DefinitionsOptions {
  now?: () => number;
}

const READ_CACHE_MS = 30_000;

interface CacheEntry<T> {
  target: TargetId;
  db: string;
  at: number;
  value: Promise<T>;
}

/** Catalog reads kept for a while, keyed by target and database, so they can be dropped. */
function readCache<T>(now: () => number) {
  const entries = new Map<string, CacheEntry<T>>();
  return {
    get(target: TargetId, db: string, key: string, load: () => Promise<T>): Promise<T> {
      const time = now();
      for (const [id, entry] of entries) {
        if (time - entry.at >= READ_CACHE_MS) entries.delete(id);
      }
      const id = JSON.stringify([target, db, key]);
      const hit = entries.get(id);
      if (hit) return hit.value;
      const entry: CacheEntry<T> = { target, db, at: time, value: load() };
      entries.set(id, entry);
      // A failure isn't kept: the next request reads again.
      entry.value.catch(() => {
        if (entries.get(id) === entry) entries.delete(id);
      });
      return entry.value;
    },
    /** Drops the target's entries for `db`, or all of them when `db` is null. */
    drop(target: TargetId, db: string | null): void {
      for (const [id, entry] of entries) {
        if (entry.target === target && (db === null || entry.db === db)) entries.delete(id);
      }
    },
  };
}

const READ_ONLY_MESSAGE = "This connection is read-only, so its structure can't be changed.";
const REFRESH_MAX_ROWS = 1000;
const ONLY_POSTGRES = "Only PostgreSQL has materialized views.";
const MANAGED_TRIGGER_MESSAGE =
  "Dpilot manages this function for a trigger. Change it from the table's Triggers tab.";
const STALE_RUN_MESSAGE =
  "This routine changed since the statement was shown. Review it and run again.";

const LABELS: Record<DefinitionKind, string> = {
  view: "view",
  materialized_view: "materialized view",
  procedure: "procedure",
  function: "function",
};

function invalid(message: string): SchemaError {
  return new SchemaError("invalid_request", message);
}

const isRoutine = (kind: DefinitionKind): kind is RoutineRef["kind"] =>
  kind === "procedure" || kind === "function";

/** MySQL objects live in the URL's database; PostgreSQL ones default to `public`. */
function placeOf(engine: EngineId, schema: string | null): string | null {
  if (engine === "postgres") return schema ?? "public";
  if (schema !== null) throw invalid("A MySQL object belongs to the open database.");
  return null;
}

/**
 * The routine as the catalog names it. On PostgreSQL the client's argument list is only a key:
 * it must equal one overload's identity arguments, and the catalog's text is what gets used.
 * Without one, `single` picks the only overload; otherwise the overload must be named.
 */
async function catalogRoutine(
  adapter: SchemaAdapter,
  engine: EngineId,
  db: string,
  ref: RoutineRef,
  single: boolean,
): Promise<RoutineRef> {
  const schema = placeOf(engine, ref.schema);
  if (schema === null) {
    if (ref.args !== null) throw invalid("MySQL routines have no argument list.");
    return { ...ref, schema };
  }
  const identities = await adapter.routineIdentities(db, schema, ref.kind, ref.name);
  if (ref.args === null) {
    const [only] = identities;
    if (single && only !== undefined && identities.length === 1) {
      return { ...ref, schema, args: only };
    }
    if (identities.length === 0) {
      throw new SchemaError("not_found", `There's no ${ref.kind} named ${ref.name}.`);
    }
    throw invalid(`Name the argument list of the ${ref.kind} ${ref.name} you mean.`);
  }
  const args = identities.find((identity) => identity === ref.args);
  if (args === undefined) {
    const message = `There's no ${ref.kind} ${ref.name} with those arguments.`;
    throw new SchemaError("not_found", message);
  }
  return { ...ref, schema, args };
}

/**
 * The query runner splits the script it is given with the shared splitter, which always reads a
 * MySQL backslash as an escape. Under NO_BACKSLASH_ESCAPES a quoted value could then end
 * somewhere else for the splitter than for the server, so the script must split back into
 * exactly the statements built.
 */
function scriptOf(statements: string[], dialect: Dialect): string {
  const sql = statements.join(";\n");
  const split = splitStatements(sql, dialect).map((statement) => statement.text);
  const same =
    split.length === statements.length && split.every((text, i) => text === statements[i]);
  if (!same) {
    throw invalid(
      "This server reads backslashes in strings literally, so Dpilot can't send these values safely. Remove backslashes next to quotes or semicolons.",
    );
  }
  return sql;
}

/** The statements that call the routine, and the script that runs exactly them. */
async function routineCall(
  adapter: SchemaAdapter,
  engine: EngineId,
  db: string,
  request: RoutineStatementRequest,
): Promise<{ statements: string[]; sql: string }> {
  const ref = await catalogRoutine(adapter, engine, db, request.routine, true);
  const details = await adapter.routine(db, ref);
  if (details.trigger) {
    throw invalid("A trigger function runs from its trigger; it can't be run here.");
  }
  const literal = await adapter.literalMode(db);
  const statements = buildRoutineCall(details, request.values, { literal, db });
  return { statements, sql: scriptOf(statements, dialectOf(engine)) };
}

/** The current version of the object an op names; a view must be of the kind the op says. */
async function currentVersion(
  adapter: SchemaAdapter,
  db: string,
  kind: DefinitionKind,
  ref: { schema: string | null; name: string; args: string | null },
): Promise<string> {
  if (isRoutine(kind)) {
    const routine = await adapter.routine(db, { ...ref, kind });
    return routine.version;
  }
  const view = await adapter.view(db, { schema: ref.schema, table: ref.name });
  const actual: DefinitionKind = view.materialized ? "materialized_view" : "view";
  if (actual !== kind) {
    throw invalid(`${ref.name} is a ${LABELS[actual]}, not a ${LABELS[kind]}.`);
  }
  return view.version;
}

interface Plan {
  built: DefinitionStatements;
  guard: DefinitionGuard | null;
}

/** Checks the op against the catalog and builds its statements; preview and apply share it. */
async function plan(
  adapter: SchemaAdapter,
  engine: EngineId,
  db: string,
  request: DefinitionOpRequest,
): Promise<Plan> {
  const dialect = dialectOf(engine);
  const { op, kind } = request;
  const label = LABELS[kind];
  if (dialect === "mysql" && kind === "materialized_view") throw invalid(ONLY_POSTGRES);
  if (!isRoutine(kind) && request.args !== null) {
    throw invalid("Only a procedure or function has an argument list.");
  }
  if (op === "create" && request.version !== null) throw invalid(`A new ${label} has no version.`);
  const schema = placeOf(engine, request.schema);

  let name: string | null = null;
  let args: string | null = null;
  if (op !== "create") {
    if (request.name === null) throw invalid(`Choose the ${label}.`);
    name = request.name;
    let routine: RoutineDetails | null = null;
    if (isRoutine(kind) && dialect === "postgres") {
      const ref = { schema, kind, name, args: request.args };
      args = (await catalogRoutine(adapter, engine, db, ref, false)).args;
      // The routine screen and editor offer no Edit or Drop for these; the server agrees.
      routine = await adapter.routine(db, { schema, kind, name, args });
      if (routine.managedTrigger) throw invalid(MANAGED_TRIGGER_MESSAGE);
    } else if (request.args !== null) {
      throw invalid("MySQL routines have no argument list.");
    }
    if (op === "replace" || request.version !== null) {
      const current =
        routine?.version ?? (await currentVersion(adapter, db, kind, { schema, name, args }));
      if (current !== request.version) {
        throw new SchemaError(
          "stale_design",
          `The ${label} changed since it was opened. Reload it, then make your changes again.`,
        );
      }
    }
  }

  let checked: CheckedDefinition | null = null;
  if (op !== "drop") {
    if (request.text === null) throw invalid("Write the definition first.");
    const literal = await adapter.literalMode(db);
    checked = checkDefinition(request.text, dialect, {
      kind,
      db,
      schema,
      same: name === null ? null : { name },
      backslashEscapes: literal.dialect === "mysql" ? literal.backslashEscapes : true,
      standardStrings: literal.dialect === "postgres" ? literal.standardStrings : true,
    });
    if (op === "create" && checked.orReplace) {
      throw invalid(`A new ${label} can't use OR REPLACE; open the existing one to edit it.`);
    }
  }

  const target = name ?? checked?.name;
  if (target === undefined) throw invalid("Write the definition first.");
  const input = { checked, kind, schema, name: target, args };
  const built = buildDefinitionStatements(op, dialect, input);
  // A PostgreSQL routine replace must rewrite the overload the catalog named, and only it.
  if (op === "replace" && isRoutine(kind) && schema !== null && args !== null) {
    return { built, guard: { schema, kind, name: target, args } };
  }
  return { built, guard: null };
}

function previewOf(built: DefinitionStatements): SchemaPreview {
  const { statements, warnings, destructive, destructiveReasons } = built;
  return { statements, warnings, destructive, destructiveReasons };
}

export function createDefinitionsService(
  host: DefinitionsHost,
  query: QueryService,
  options: DefinitionsOptions = {},
): DefinitionsService {
  const now = options.now ?? Date.now;
  const overviews = readCache<SchemaOverview>(now);
  const summaries = readCache<RoutinesSummary>(now);
  host.onInvalidate((target, db) => {
    overviews.drop(target, db);
    summaries.drop(target, db);
  });
  host.onForget((target) => {
    overviews.drop(target, null);
    summaries.drop(target, null);
  });

  /** Runs a change on the target's schema adapter; a read-only target is refused first. */
  function change<T>(
    target: TargetId,
    use: (adapter: SchemaAdapter, engine: EngineId) => Promise<T>,
  ): Promise<T> {
    return host.schema(target, async (adapter, ctx, engine) => {
      if (ctx.readOnly) throw new SchemaError("read_only", READ_ONLY_MESSAGE);
      return use(adapter, engine);
    });
  }

  /** Read-only connections run only reads: procedures and refreshes are refused here. */
  function refuseWrites(ctx: AdapterContext, sql: string, engine: EngineId): void {
    const dialect = dialectOf(engine);
    if (ctx.readOnly) refuseNonReads(splitStatements(sql, dialect), dialect);
  }

  return {
    view: (target, db, ref) =>
      host.schema(target, (adapter, _ctx, engine) =>
        adapter.view(db, { schema: placeOf(engine, ref.schema), table: ref.table }),
      ),

    routine: (target, db, ref) =>
      host.schema(target, async (adapter, _ctx, engine) =>
        adapter.routine(db, await catalogRoutine(adapter, engine, db, ref, true)),
      ),

    routineStatement: (target, db, request) =>
      host.schema(target, async (adapter, _ctx, engine) => {
        const { statements } = await routineCall(adapter, engine, db, request);
        return { statements };
      }),

    async routineRun(target, db, request) {
      const { sql, writes } = await host.schema(target, async (adapter, ctx, engine) => {
        const { statements, sql: script } = await routineCall(adapter, engine, db, request);
        // The values are sent, not the text: if the routine changed since the preview, the
        // rebuilt statements differ from the ones shown, and the run is refused.
        const shown = request.statements;
        const same =
          shown.length === statements.length && shown.every((text, i) => text === statements[i]);
        if (!same) throw new SchemaError("stale_design", STALE_RUN_MESSAGE);
        refuseWrites(ctx, script, engine);
        return { sql: script, writes: !ctx.readOnly };
      });
      const { runId, tab, maxRows } = request;
      const run = await query.run(target, {
        runId,
        sql,
        database: db,
        tab,
        maxRows,
        confirmed: true,
      });
      // A procedure, or a function on a writable connection, may have changed the structure.
      if (writes) host.invalidate(target, db);
      return run;
    },

    async viewRefresh(target, db, request) {
      const sql = await host.schema(target, async (adapter, ctx, engine) => {
        if (engine !== "postgres") {
          throw new SchemaError("unsupported", ONLY_POSTGRES, null, null, ONLY_POSTGRES);
        }
        const ref = { schema: placeOf(engine, request.ref.schema), table: request.ref.table };
        const statement = buildRefresh(ref, request.concurrently);
        refuseWrites(ctx, statement, engine);
        const view = await adapter.view(db, ref);
        if (!view.materialized) throw invalid("Only a materialized view can be refreshed.");
        return statement;
      });
      const { runId, tab } = request;
      return query.run(target, {
        runId,
        sql,
        database: db,
        tab,
        maxRows: REFRESH_MAX_ROWS,
        confirmed: true,
      });
    },

    definitionPreview: (target, db, request) =>
      change(target, async (adapter, engine) =>
        previewOf((await plan(adapter, engine, db, request)).built),
      ),

    definitionApply: (target, db, request) =>
      change(target, async (adapter, engine) => {
        const { built, guard } = await plan(adapter, engine, db, request);
        if (built.destructive && !request.confirmed) {
          throw new SchemaError(
            "confirmation_required",
            built.destructiveReasons.join(" ") || "This change needs confirmation.",
            built.statements,
          );
        }
        try {
          return await adapter.runDefinition(db, built.statements, built.atomic, guard);
        } finally {
          host.invalidate(target, db);
        }
      }),

    overview: (target, db, schema) =>
      host.schema(target, async (adapter, _ctx, engine) => {
        const place = placeOf(engine, schema);
        const key = JSON.stringify(place);
        return overviews.get(target, db, key, () => adapter.overview(db, place));
      }),

    routinesSummary: (target, db, schema, bodies) =>
      host.schema(target, async (adapter, _ctx, engine) => {
        const place = placeOf(engine, schema);
        const key = JSON.stringify([place, bodies]);
        return summaries.get(target, db, key, () => adapter.routinesSummary(db, place, bodies));
      }),
  };
}

