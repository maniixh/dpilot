import type { OverviewTable, RoutinesSummary, SchemaOverview } from "@dpilot/shared";
import { z } from "zod";
import { numberish, parseRows, textish } from "../engines/rows.ts";
import type { SqlClient } from "../engines/types.ts";
import {
  checkOverviewLimits,
  finishOverview,
  groupByTable,
  overviewForeignKey,
  overviewTable,
} from "./overview.ts";
import { viewDefinition } from "./postgres-routines.ts";
import {
  COLUMNS_SELECT,
  columnRow,
  FOREIGN_KEY_SELECT,
  foreignKeyRow,
  INDEXES_SELECT,
  indexRow,
  postgresColumn,
  postgresForeignKeys,
  postgresIndexes,
} from "./postgres-schema.ts";

const RELKINDS = "('r', 'p', 'v', 'm')";
// Partitions are reached through their parent, so the overview leaves them out.
const LISTED = `c.relkind IN ${RELKINDS} AND NOT c.relispartition`;

// Every read covers the whole schema: the number of queries never depends on its size.
const COUNTS_SQL = `SELECT current_setting('server_version') AS version,
  (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = $1 AND ${LISTED}) AS tables,
  (SELECT count(*)::int FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = $1 AND ${LISTED} AND a.attnum > 0
    AND NOT a.attisdropped) AS columns`;
const TABLES_SQL = `SELECT c.relname::text AS name, c.relkind::text AS kind,
  obj_description(c.oid, 'pg_class') AS comment
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = $1 AND ${LISTED}
  ORDER BY c.relname`;
const PRIMARY_KEYS_SQL = `SELECT c.relname::text AS relation, con.conname::text AS name,
  k.ord::int AS ord, a.attname::text AS "column"
  FROM pg_constraint con
  JOIN pg_class c ON c.oid = con.conrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  CROSS JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
  JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
  WHERE n.nspname = $1 AND con.contype = 'p' AND NOT c.relispartition
  ORDER BY c.relname, k.ord`;
const VIEWS_SQL = `SELECT c.relname::text AS name, c.relkind::text AS kind,
  c.reloptions::text[] AS options, pg_get_viewdef(c.oid, true) AS definition
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = $1 AND c.relkind IN ('v', 'm')
  ORDER BY c.relname`;
// The routines the sidebar lists: functions and procedures, without extension members.
const ROUTINES_SQL = (bodies: boolean) => `SELECT p.proname::text AS name,
  p.prokind::text AS kind, pg_get_function_identity_arguments(p.oid) AS args,
  pg_get_function_arguments(p.oid) AS signature,
  CASE WHEN p.prokind = 'p' THEN NULL ELSE pg_get_function_result(p.oid) END AS returns,
  obj_description(p.oid, 'pg_proc') AS comment,
  ${bodies ? "pg_get_functiondef(p.oid)" : "NULL::text"} AS definition
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = $1 AND p.prokind IN ('f', 'p')
    AND NOT EXISTS (
      SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass
        AND d.objid = p.oid AND d.deptype = 'e')
  ORDER BY p.proname, args`;

const countsRow = z.object({ version: textish, tables: numberish, columns: numberish });
const tableRow = z.object({ name: textish, kind: textish, comment: textish.nullable() });
const primaryKeyRow = z.object({
  relation: textish,
  name: textish,
  ord: numberish,
  column: textish,
});
const viewRow = z.object({
  name: textish,
  kind: textish,
  options: z.array(textish).nullable(),
  definition: textish,
});
const routineRow = z.object({
  name: textish,
  kind: textish,
  args: textish,
  signature: textish,
  returns: textish.nullable(),
  comment: textish.nullable(),
  definition: textish.nullable(),
});

/**
 * The parts shared with the per-table reader, built on first use: postgres-schema.ts imports
 * this module, so its constants aren't initialised yet while this one loads.
 */
function shared() {
  return {
    columnsSql: `${COLUMNS_SELECT}
  WHERE n.nspname = $1 AND ${LISTED} AND a.attnum > 0 AND NOT a.attisdropped
  ORDER BY c.relname, a.attnum`,
    indexesSql: `${INDEXES_SELECT}
  WHERE n.nspname = $1 AND NOT c.relispartition AND NOT i.indisprimary
  ORDER BY c.relname, ic.relname, k.ord`,
    // Only the FKs users declared: not the clones PostgreSQL adds for partitions (PG 12+).
    foreignKeysSql: `${FOREIGN_KEY_SELECT} AND fn.nspname = $1 AND con.conparentid = 0
  AND NOT fc.relispartition
  ORDER BY fc.relname, con.conname, k.ord`,
    columnRow: columnRow.extend({ relation: textish }),
    indexRow: indexRow.extend({ relation: textish }),
  };
}

const KINDS: Record<string, OverviewTable["kind"]> = {
  r: "table",
  p: "table",
  v: "view",
  m: "materialized_view",
};

export async function readPostgresOverview(
  sql: SqlClient,
  db: string,
  schema: string,
): Promise<SchemaOverview> {
  const params = [schema];
  const parts = shared();
  const [counts] = parseRows(countsRow, await sql.query(COUNTS_SQL, params));
  checkOverviewLimits(`The schema ${schema}`, counts?.tables ?? 0, counts?.columns ?? 0);
  const tables = parseRows(tableRow, await sql.query(TABLES_SQL, params));
  const columns = groupByTable(
    parseRows(parts.columnRow, await sql.query(parts.columnsSql, params)),
    (row) => row.relation,
  );
  const primaryKeys = groupByTable(
    parseRows(primaryKeyRow, await sql.query(PRIMARY_KEYS_SQL, params)),
    (row) => row.relation,
  );
  const indexes = groupByTable(
    parseRows(parts.indexRow, await sql.query(parts.indexesSql, params)),
    (row) => row.relation,
  );
  const foreignKeys = groupByTable(
    parseRows(foreignKeyRow, await sql.query(parts.foreignKeysSql, params)),
    (row) => row.fromTable,
  );
  const listed = tables.flatMap((table) => {
    const kind = KINDS[table.kind];
    return kind === undefined ? [] : [{ ...table, kind }];
  });
  return finishOverview({
    db,
    schema,
    serverVersion: counts?.version ?? "",
    tables: listed.map((table) => {
      const key = [...(primaryKeys.get(table.name) ?? [])].sort((a, b) => a.ord - b.ord);
      const [first] = key;
      return overviewTable({
        schema,
        name: table.name,
        kind: table.kind,
        comment: table.comment ?? "",
        columns: (columns.get(table.name) ?? []).map((row) => postgresColumn(row)),
        primaryKey: first ? { name: first.name, columns: key.map((row) => row.column) } : null,
        indexes: postgresIndexes(indexes.get(table.name) ?? []),
      });
    }),
    foreignKeys: listed.flatMap((table) =>
      postgresForeignKeys(foreignKeys.get(table.name) ?? []).map((key) =>
        overviewForeignKey(schema, table.name, key),
      ),
    ),
  });
}

export async function readPostgresRoutinesSummary(
  sql: SqlClient,
  schema: string,
  bodies: boolean,
): Promise<RoutinesSummary> {
  const views = parseRows(viewRow, await sql.query(VIEWS_SQL, [schema]));
  const routines = parseRows(routineRow, await sql.query(ROUTINES_SQL(bodies), [schema]));
  return {
    views: views.map((view) => ({
      name: view.name,
      materialized: view.kind === "m",
      definition: viewDefinition(schema, view.name, view),
    })),
    routines: routines.map((routine) => ({
      ref: {
        schema,
        kind: routine.kind === "p" ? ("procedure" as const) : ("function" as const),
        name: routine.name,
        args: routine.args,
      },
      signature: routine.signature,
      returns: routine.returns,
      comment: routine.comment ?? "",
      definition: bodies ? routine.definition : null,
    })),
  };
}
