import type { OverviewTable, RoutinesSummary, SchemaOverview } from "@dpilot/shared";
import { z } from "zod";
import { numberish, parseRows, textish } from "../engines/rows.ts";
import type { SqlClient } from "../engines/types.ts";
import {
  COLUMNS_SELECT,
  columnRow,
  FOREIGN_KEY_SELECT,
  foreignKeyRow,
  INDEXES_SELECT,
  indexRow,
  isMysql8013,
  type MysqlEngine,
  mysqlColumn,
  mysqlForeignKeys,
  mysqlKeys,
} from "./mysql-schema.ts";
import {
  checkOverviewLimits,
  finishOverview,
  groupByTable,
  overviewForeignKey,
  overviewTable,
} from "./overview.ts";

const TABLE_TYPES = "('BASE TABLE', 'VIEW', 'SYSTEM VIEW')";
/**
 * information_schema compares names case-insensitively, so `Users` and `users` would tie and
 * could come back in either order; a binary key keeps every read in the same order.
 */
const bin = (column: string) => `CAST(${column} AS BINARY)`;

// Every read covers the whole database: the number of queries never depends on its size.
const COUNTS_SQL =
  "SELECT VERSION() AS version, " +
  "(SELECT COUNT(*) FROM information_schema.TABLES " +
  `WHERE TABLE_SCHEMA = ? AND TABLE_TYPE IN ${TABLE_TYPES}) AS \`tables\`, ` +
  "(SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ?) AS `columns`";
const TABLES_SQL =
  "SELECT TABLE_NAME AS name, TABLE_TYPE AS type, TABLE_COMMENT AS comment " +
  `FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY ${bin("TABLE_NAME")}`;
const VIEWS_SQL =
  "SELECT TABLE_NAME AS name, VIEW_DEFINITION AS definition " +
  `FROM information_schema.VIEWS WHERE TABLE_SCHEMA = ? ORDER BY ${bin("TABLE_NAME")}`;
// RETURNS is a reserved word, so every alias is quoted.
const ROUTINES_SQL = (bodies: boolean) =>
  "SELECT ROUTINE_NAME AS `name`, ROUTINE_TYPE AS `type`, DTD_IDENTIFIER AS `returns`, " +
  `ROUTINE_COMMENT AS \`comment\`, ${bodies ? "ROUTINE_DEFINITION" : "NULL"} AS \`definition\` ` +
  "FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ? " +
  `ORDER BY ${bin("ROUTINE_NAME")}, ROUTINE_TYPE`;
// Position 0 is a function's return value, not a parameter.
const PARAMETERS_SQL =
  "SELECT SPECIFIC_NAME AS `name`, ROUTINE_TYPE AS `type`, PARAMETER_MODE AS `mode`, " +
  "PARAMETER_NAME AS `param`, DTD_IDENTIFIER AS `dataType` FROM information_schema.PARAMETERS " +
  "WHERE SPECIFIC_SCHEMA = ? AND ORDINAL_POSITION > 0 " +
  `ORDER BY ${bin("SPECIFIC_NAME")}, ROUTINE_TYPE, ORDINAL_POSITION`;

const countsRow = z.object({ version: textish, tables: numberish, columns: numberish });
const tableRow = z.object({ name: textish, type: textish, comment: textish.nullable() });
const viewRow = z.object({ name: textish, definition: textish.nullable() });
const routineRow = z.object({
  name: textish,
  type: textish,
  returns: textish.nullable(),
  comment: textish.nullable(),
  definition: textish.nullable(),
});
const parameterRow = z.object({
  name: textish,
  type: textish,
  mode: textish.nullable(),
  param: textish.nullable(),
  dataType: textish,
});

const KINDS: Record<string, OverviewTable["kind"]> = {
  "BASE TABLE": "table",
  VIEW: "view",
  "SYSTEM VIEW": "view",
};

/**
 * The parts shared with the per-table reader, built on first use: mysql-schema.ts imports this
 * module, so its constants aren't initialised yet while this one loads.
 */
function shared(functional: boolean) {
  return {
    columnsSql:
      `${COLUMNS_SELECT}WHERE TABLE_SCHEMA = ? ` +
      `ORDER BY ${bin("TABLE_NAME")}, ORDINAL_POSITION`,
    indexesSql:
      `${INDEXES_SELECT(functional)}WHERE TABLE_SCHEMA = ? ` +
      `ORDER BY ${bin("TABLE_NAME")}, ${bin("INDEX_NAME")}, SEQ_IN_INDEX`,
    foreignKeysSql:
      `${FOREIGN_KEY_SELECT}WHERE k.TABLE_SCHEMA = ? AND k.REFERENCED_TABLE_NAME IS NOT NULL ` +
      `ORDER BY ${bin("k.TABLE_NAME")}, ${bin("k.CONSTRAINT_NAME")}, k.ORDINAL_POSITION`,
    columnRow: columnRow.extend({ relation: textish }),
    indexRow: indexRow.extend({ relation: textish }),
  };
}

/** By code unit, so the order (and the version) never depends on the server's collation. */
function byName<T extends { name: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * `IN a int, OUT b varchar(20)` for a procedure; `a int` for a function, whose parameters are
 * all IN (the server still reports the mode).
 */
function signatures(rows: readonly z.output<typeof parameterRow>[]): Map<string, string> {
  const lists = groupByTable(rows, (row) => JSON.stringify([row.type.toUpperCase(), row.name]));
  return new Map(
    [...lists].map(([key, params]) => [
      key,
      params
        .map((row) => {
          const mode = row.type.toUpperCase() === "PROCEDURE" ? row.mode : null;
          return [mode, row.param, row.dataType].filter((part) => part).join(" ");
        })
        .join(", "),
    ]),
  );
}

export async function readMysqlOverview(
  sql: SqlClient,
  db: string,
  engine: MysqlEngine,
): Promise<SchemaOverview> {
  const [counts] = parseRows(countsRow, await sql.query(COUNTS_SQL, [db, db]));
  checkOverviewLimits(`The database ${db}`, counts?.tables ?? 0, counts?.columns ?? 0);
  const serverVersion = counts?.version ?? "";
  const parts = shared(isMysql8013(engine, serverVersion));
  const params = [db];
  const tables = parseRows(tableRow, await sql.query(TABLES_SQL, params));
  const columns = groupByTable(
    parseRows(parts.columnRow, await sql.query(parts.columnsSql, params)),
    (row) => row.relation,
  );
  const keys = groupByTable(
    parseRows(parts.indexRow, await sql.query(parts.indexesSql, params)),
    (row) => row.relation,
  );
  const foreignKeys = groupByTable(
    parseRows(foreignKeyRow, await sql.query(parts.foreignKeysSql, params)),
    (row) => row.fromTable,
  );
  const listed = byName(
    tables.flatMap((table) => {
      const kind = KINDS[table.type.toUpperCase()];
      return kind === undefined ? [] : [{ ...table, kind }];
    }),
  );
  return finishOverview({
    db,
    schema: null,
    serverVersion,
    tables: listed.map((table) => {
      const { primaryKey, indexes } = mysqlKeys(engine, keys.get(table.name) ?? []);
      return overviewTable({
        schema: null,
        name: table.name,
        kind: table.kind,
        // MySQL reports a view's comment as "VIEW".
        comment: table.kind === "view" ? "" : (table.comment ?? ""),
        columns: (columns.get(table.name) ?? []).map((row) => mysqlColumn(row, engine)),
        primaryKey: primaryKey && { name: "PRIMARY", columns: primaryKey.columns },
        indexes,
      });
    }),
    foreignKeys: listed.flatMap((table) =>
      mysqlForeignKeys(foreignKeys.get(table.name) ?? [], db).map((key) =>
        overviewForeignKey(null, table.name, key),
      ),
    ),
  });
}

export async function readMysqlRoutinesSummary(
  sql: SqlClient,
  db: string,
  bodies: boolean,
): Promise<RoutinesSummary> {
  const views = parseRows(viewRow, await sql.query(VIEWS_SQL, [db]));
  const routines = parseRows(routineRow, await sql.query(ROUTINES_SQL(bodies), [db]));
  const params = signatures(parseRows(parameterRow, await sql.query(PARAMETERS_SQL, [db])));
  return {
    views: views.map((view) => ({
      name: view.name,
      materialized: false,
      definition: view.definition ?? "",
    })),
    routines: routines.flatMap((routine) => {
      const type = routine.type.toUpperCase();
      if (type !== "PROCEDURE" && type !== "FUNCTION") return [];
      const kind = type === "PROCEDURE" ? ("procedure" as const) : ("function" as const);
      return [
        {
          ref: { schema: null, kind, name: routine.name, args: null },
          signature: params.get(JSON.stringify([type, routine.name])) ?? "",
          returns: kind === "function" ? routine.returns : null,
          comment: routine.comment ?? "",
          definition: bodies ? routine.definition : null,
        },
      ];
    }),
  };
}
