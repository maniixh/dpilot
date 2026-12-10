import type {
  DependencyEntry,
  RoutineDetails,
  RoutineKind,
  RoutineParam,
  RoutineRef,
  ViewDetails,
} from "@dpilot/shared";
import { z } from "zod";
import { qualified } from "../engines/dialect.ts";
import { numberish, parseRows, textish } from "../engines/rows.ts";
import type { SqlClient, SqlResult, SqlTransaction } from "../engines/types.ts";
import type { RunChecks } from "./catalog.ts";
import { MANAGED_FUNCTION_COMMENT } from "./triggers.ts";
import { type DefinitionGuard, SchemaError } from "./types.ts";
import { definitionVersion } from "./version.ts";

const PROKIND: Record<RoutineKind, string> = { function: "f", procedure: "p" };

const ROUTINE_SQL = `SELECT p.oid::text AS oid, p.proname::text AS name,
  pg_get_function_identity_arguments(p.oid) AS args,
  CASE WHEN p.prokind = 'p' THEN NULL ELSE pg_get_function_result(p.oid) END AS returns,
  p.proretset AS "returnsSet", (p.prorettype = 'trigger'::regtype) AS trigger,
  l.lanname::text AS language, p.prosecdef AS "securityDefiner",
  p.provolatile::text AS volatility, obj_description(p.oid, 'pg_proc') AS comment,
  pg_get_userbyid(p.proowner)::text AS owner, pg_get_functiondef(p.oid) AS definition
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  JOIN pg_language l ON l.oid = p.prolang
  WHERE n.nspname = $1 AND p.proname = $2 AND p.prokind = $3`;
// pg_get_function_arg_default counts every argument, OUT ones included, from 1.
const PARAMS_SQL = `SELECT a.ord::int AS ord, NULLIF(a.name, '') AS name,
  COALESCE(a.mode, 'i') AS mode, format_type(a.typ, NULL) AS type,
  pg_get_function_arg_default(p.oid, a.ord::int) AS "default"
  FROM pg_proc p
  CROSS JOIN LATERAL unnest(COALESCE(p.proallargtypes, p.proargtypes::oid[]),
    p.proargmodes::text[], p.proargnames) WITH ORDINALITY AS a(typ, mode, name, ord)
  WHERE p.oid = $1::oid
  ORDER BY a.ord`;
const IDENTITIES_SQL = `SELECT pg_get_function_identity_arguments(p.oid) AS args
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = $1 AND p.proname = $2 AND p.prokind = $3
  ORDER BY 1`;
// xmin changes when a statement in this transaction rewrites the row.
const XMIN_SQL = `SELECT p.xmin::text AS xmin
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = $1 AND p.proname = $2 AND p.prokind = $3
  AND pg_get_function_identity_arguments(p.oid) = $4`;
// PostgreSQL refreshes CONCURRENTLY only with a unique index on plain columns and no WHERE.
const VIEW_SQL = `SELECT c.oid::text AS oid, c.relkind::text AS kind,
  c.relispopulated AS populated, c.reloptions::text[] AS options,
  pg_get_viewdef(c.oid, true) AS definition,
  EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.oid AND i.indisunique
    AND i.indisvalid AND i.indpred IS NULL AND i.indexprs IS NULL) AS "uniqueIndex"
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('v', 'm')`;
const VIEW_COLUMNS_SQL = `SELECT a.attname::text AS name,
  format_type(a.atttypid, a.atttypmod) AS type, NOT a.attnotnull AS nullable,
  col_description(a.attrelid, a.attnum) AS comment
  FROM pg_attribute a
  WHERE a.attrelid = $1::oid AND a.attnum > 0 AND NOT a.attisdropped
  ORDER BY a.attnum`;
// A view's query is its _RETURN rule, which pg_depend links to what the query reads.
const USES_RELATIONS_SQL = `SELECT DISTINCT c.relkind::text AS kind, n.nspname::text AS schema,
  c.relname::text AS name, NULL::text AS args
  FROM pg_rewrite r
  JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = r.oid
  JOIN pg_class c ON d.refclassid = 'pg_class'::regclass AND c.oid = d.refobjid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE r.ev_class = $1::oid AND c.oid <> $1::oid`;
const USES_ROUTINES_SQL = `SELECT DISTINCT p.prokind::text AS kind, n.nspname::text AS schema,
  p.proname::text AS name, pg_get_function_identity_arguments(p.oid) AS args
  FROM pg_rewrite r
  JOIN pg_depend d ON d.classid = 'pg_rewrite'::regclass AND d.objid = r.oid
  JOIN pg_proc p ON d.refclassid = 'pg_proc'::regclass AND p.oid = d.refobjid
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE r.ev_class = $1::oid AND n.nspname NOT IN ('pg_catalog', 'information_schema')`;
const USED_BY_SQL = `SELECT DISTINCT c.relkind::text AS kind, n.nspname::text AS schema,
  c.relname::text AS name, NULL::text AS args
  FROM pg_depend d
  JOIN pg_rewrite r ON d.classid = 'pg_rewrite'::regclass AND r.oid = d.objid
  JOIN pg_class c ON c.oid = r.ev_class
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE d.refclassid = 'pg_class'::regclass AND d.refobjid = $1::oid AND c.oid <> $1::oid`;

const routineRow = z.object({
  oid: textish,
  name: textish,
  args: textish,
  returns: textish.nullable(),
  returnsSet: z.boolean(),
  trigger: z.boolean(),
  language: textish,
  securityDefiner: z.boolean(),
  volatility: textish,
  comment: textish.nullable(),
  owner: textish,
  definition: textish.nullable(),
});
const paramRow = z.object({
  ord: numberish,
  name: textish.nullable(),
  mode: textish,
  type: textish,
  default: textish.nullable(),
});
const identityRow = z.object({ args: textish });
const xminRow = z.object({ xmin: textish });
const viewRow = z.object({
  oid: textish,
  kind: textish,
  populated: z.boolean(),
  options: z.array(textish).nullable(),
  definition: textish,
  uniqueIndex: z.boolean(),
});
const viewColumnRow = z.object({
  name: textish,
  type: textish,
  nullable: z.boolean(),
  comment: textish.nullable(),
});
const dependencyRow = z.object({
  kind: textish,
  schema: textish,
  name: textish,
  args: textish.nullable(),
});

const PARAM_MODES: Record<string, RoutineParam["mode"]> = {
  i: "in",
  o: "out",
  b: "inout",
  v: "variadic",
};
const VOLATILITY: Record<string, RoutineDetails["volatility"]> = {
  i: "immutable",
  s: "stable",
  v: "volatile",
};
const RELATION_KINDS: Record<string, DependencyEntry["kind"]> = {
  r: "table",
  p: "table",
  f: "table",
  v: "view",
  m: "materialized_view",
};
const ROUTINE_KINDS: Record<string, DependencyEntry["kind"]> = {
  f: "function",
  p: "procedure",
};

/**
 * Columns of a function that returns a row: its TABLE columns, or its OUT and INOUT parameters
 * when there are two or more (one is a plain value). PostgreSQL names an unnamed one `columnN`.
 */
function returnColumns(
  kind: RoutineKind,
  rows: readonly z.output<typeof paramRow>[],
): RoutineDetails["returnColumns"] {
  if (kind !== "function") return null;
  const table = rows.filter((row) => row.mode === "t");
  const outs = rows.filter((row) => row.mode === "o" || row.mode === "b");
  const columns = table.length > 0 ? table : outs.length >= 2 ? outs : [];
  if (columns.length === 0) return null;
  return columns.map((row) => ({ name: row.name ?? `column${row.ord}`, type: row.type }));
}

function notFound(label: string): SchemaError {
  return new SchemaError("not_found", `${label} doesn't exist.`);
}

export async function readPostgresRoutine(
  sql: SqlClient,
  schema: string,
  ref: RoutineRef,
): Promise<RoutineDetails> {
  const rows = parseRows(
    routineRow,
    await sql.query(ROUTINE_SQL, [schema, ref.name, PROKIND[ref.kind]]),
  );
  const matches = ref.args === null ? rows : rows.filter((row) => row.args === ref.args);
  const [row] = matches;
  const label = `The ${ref.kind} ${schema}.${ref.name}(${ref.args ?? ""})`;
  if (row === undefined || matches.length > 1) throw notFound(label);
  const paramRows = parseRows(paramRow, await sql.query(PARAMS_SQL, [row.oid]));
  const params = paramRows.flatMap((param): RoutineParam[] => {
    const mode = PARAM_MODES[param.mode];
    if (mode === undefined) return [];
    return [{ name: param.name, mode, type: param.type, default: param.default }];
  });
  const comment = row.comment ?? "";
  const body = {
    ref: { schema, kind: ref.kind, name: row.name, args: row.args },
    params,
    returns: row.returns,
    returnsSet: row.returnsSet,
    returnColumns: returnColumns(ref.kind, paramRows),
    language: row.language,
    security: row.securityDefiner ? ("definer" as const) : ("invoker" as const),
    deterministic: null,
    volatility: VOLATILITY[row.volatility] ?? null,
    dataAccess: null,
    comment,
    owner: row.owner,
    definition: row.definition,
    definitionNote: null,
    trigger: row.trigger,
    managedTrigger:
      row.trigger && row.name.startsWith("dpilot_trg_") && comment === MANAGED_FUNCTION_COMMENT,
  };
  const { definition, ref: _ref, ...signature } = body;
  const version = await definitionVersion({
    kind: ref.kind,
    name: row.name,
    args: row.args,
    definition,
    signature: JSON.stringify(signature),
  });
  return { ...body, version };
}

/**
 * `pg_get_viewdef` gives only the query, so the statement around it is built here: the
 * relation's options as `WITH (…)`, and a view's `check_option` as `WITH … CHECK OPTION`.
 */
export function viewDefinition(
  schema: string,
  name: string,
  row: Pick<z.output<typeof viewRow>, "kind" | "options" | "definition">,
): string {
  const materialized = row.kind === "m";
  const options = row.options ?? [];
  const check = options.find((option) => option.startsWith("check_option="))?.slice(13);
  const rest = options.filter((option) => !option.startsWith("check_option="));
  const target = qualified("postgres", { schema, table: name });
  const withOptions = rest.length > 0 ? ` WITH (${rest.join(", ")})` : "";
  const query = row.definition.trimEnd().replace(/;$/, "");
  const checkOption = check === undefined ? "" : `\n  WITH ${check.toUpperCase()} CHECK OPTION`;
  const kind = materialized ? "MATERIALIZED VIEW" : "VIEW";
  return `CREATE ${kind} ${target}${withOptions} AS\n${query}${checkOption};`;
}

function dependencies(
  rows: readonly z.output<typeof dependencyRow>[],
  kinds: Record<string, DependencyEntry["kind"]>,
): DependencyEntry[] {
  return rows.flatMap((row): DependencyEntry[] => {
    const kind = kinds[row.kind];
    return kind === undefined ? [] : [{ kind, schema: row.schema, name: row.name, args: row.args }];
  });
}

const byName = (a: DependencyEntry, b: DependencyEntry) =>
  `${a.schema}\0${a.name}\0${a.args}`.localeCompare(`${b.schema}\0${b.name}\0${b.args}`);

export async function readPostgresView(
  sql: SqlClient,
  schema: string,
  name: string,
): Promise<ViewDetails> {
  const [row] = parseRows(viewRow, await sql.query(VIEW_SQL, [schema, name]));
  if (row === undefined) throw notFound(`The view ${schema}.${name}`);
  const params = [row.oid];
  const columns = parseRows(viewColumnRow, await sql.query(VIEW_COLUMNS_SQL, params));
  const relations = parseRows(dependencyRow, await sql.query(USES_RELATIONS_SQL, params));
  const routines = parseRows(dependencyRow, await sql.query(USES_ROUTINES_SQL, params));
  const users = parseRows(dependencyRow, await sql.query(USED_BY_SQL, params));
  const materialized = row.kind === "m";
  const definition = viewDefinition(schema, name, row);
  const body = {
    ref: { schema, table: name },
    materialized,
    populated: materialized ? row.populated : null,
    canRefreshConcurrently: materialized && row.populated && row.uniqueIndex,
    columns: columns.map((column) => ({ ...column, comment: column.comment ?? "" })),
    definition,
    generated: true,
    dependencies: {
      uses: [
        ...dependencies(relations, RELATION_KINDS),
        ...dependencies(routines, ROUTINE_KINDS),
      ].sort(byName),
      usedBy: dependencies(users, RELATION_KINDS).sort(byName),
    },
  };
  const version = await definitionVersion({
    kind: materialized ? "materialized_view" : "view",
    name,
    args: null,
    definition,
    signature: JSON.stringify(body.columns),
  });
  return { ...body, version };
}

export async function postgresRoutineIdentities(
  sql: SqlTransaction,
  schema: string,
  kind: RoutineKind,
  name: string,
): Promise<string[]> {
  const rows = parseRows(
    identityRow,
    await sql.query(IDENTITIES_SQL, [schema, name, PROKIND[kind]]),
  );
  return rows.map((row) => row.args);
}

/**
 * Defense in depth behind the preflight: Bun.SQL sends text without parameters as a simple
 * query, so the server runs every statement in it. One statement reports its command tag;
 * several come back as a list of results with no tag of their own, which `toSqlResult` reads as
 * a null command.
 */
function oneStatement(result: SqlResult): void {
  if (result.command === null) {
    throw new SchemaError("invalid_request", "Write exactly one statement.");
  }
}

async function guardedXmin(tx: SqlTransaction, guard: DefinitionGuard): Promise<string | null> {
  const params = [guard.schema, guard.name, PROKIND[guard.kind], guard.args];
  const [row] = parseRows(xminRow, await tx.query(XMIN_SQL, params));
  return row?.xmin ?? null;
}

/**
 * The checks a PostgreSQL definition run makes inside its transaction. With a guard, the run
 * must rewrite the guarded overload (its row's xmin changes) and leave the set of overloads as
 * it was; otherwise the text added an overload or replaced a different one, and it rolls back.
 */
export function definitionChecks(guard: DefinitionGuard | null): Partial<RunChecks> {
  if (guard === null) return { afterStatement: oneStatement };
  let before: { identities: string[]; xmin: string | null } = { identities: [], xmin: null };
  const read = async (tx: SqlTransaction) => ({
    identities: await postgresRoutineIdentities(tx, guard.schema, guard.kind, guard.name),
    xmin: await guardedXmin(tx, guard),
  });
  return {
    afterStatement: oneStatement,
    start: async (tx) => {
      before = await read(tx);
    },
    finish: async (tx) => {
      const after = await read(tx);
      const sameSet = JSON.stringify(after.identities) === JSON.stringify(before.identities);
      if (before.xmin === null || after.xmin === before.xmin || !sameSet) {
        throw new SchemaError(
          "invalid_request",
          "This changes the argument list. Create it as new, then drop the old one.",
        );
      }
    },
  };
}
