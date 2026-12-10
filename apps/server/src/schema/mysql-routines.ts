import type { DependencyEntry, RoutineDetails, RoutineRef, ViewDetails } from "@dpilot/shared";
import { z } from "zod";
import { quoteIdent } from "../engines/dialect.ts";
import { parseRows, textish } from "../engines/rows.ts";
import type { SqlClient, SqlResult } from "../engines/types.ts";
import { SchemaError } from "./types.ts";
import { definitionVersion } from "./version.ts";

// DETERMINISTIC is a reserved word, so every alias is quoted.
const ROUTINE_SQL =
  "SELECT ROUTINE_NAME AS `name`, DTD_IDENTIFIER AS `returns`, ROUTINE_BODY AS `body`, " +
  "IS_DETERMINISTIC AS `deterministic`, SQL_DATA_ACCESS AS `dataAccess`, " +
  "SECURITY_TYPE AS `security`, ROUTINE_COMMENT AS `comment`, DEFINER AS `definer` " +
  "FROM information_schema.ROUTINES " +
  "WHERE ROUTINE_SCHEMA = ? AND ROUTINE_NAME = ? AND ROUTINE_TYPE = ?";
// Position 0 is a function's return value, not a parameter.
const PARAMS_SQL =
  "SELECT PARAMETER_MODE AS mode, PARAMETER_NAME AS name, DTD_IDENTIFIER AS type " +
  "FROM information_schema.PARAMETERS " +
  "WHERE SPECIFIC_SCHEMA = ? AND SPECIFIC_NAME = ? AND ROUTINE_TYPE = ? AND ORDINAL_POSITION > 0 " +
  "ORDER BY ORDINAL_POSITION";
const VIEW_SQL =
  "SELECT TABLE_NAME AS name FROM information_schema.VIEWS " +
  "WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?";
const VIEW_COLUMNS_SQL =
  "SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable, " +
  "COLUMN_COMMENT AS comment FROM information_schema.COLUMNS " +
  "WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION";
const USES_TABLES_SQL =
  "SELECT u.TABLE_SCHEMA AS `schema`, u.TABLE_NAME AS name, t.TABLE_TYPE AS type " +
  "FROM information_schema.VIEW_TABLE_USAGE u " +
  "LEFT JOIN information_schema.TABLES t " +
  "ON t.TABLE_SCHEMA = u.TABLE_SCHEMA AND t.TABLE_NAME = u.TABLE_NAME " +
  "WHERE u.VIEW_SCHEMA = ? AND u.VIEW_NAME = ? ORDER BY 1, 2";
// A view can call stored functions, never procedures.
const USES_ROUTINES_SQL =
  "SELECT SPECIFIC_SCHEMA AS `schema`, SPECIFIC_NAME AS name " +
  "FROM information_schema.VIEW_ROUTINE_USAGE " +
  "WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY 1, 2";
const USED_BY_SQL =
  "SELECT VIEW_SCHEMA AS `schema`, VIEW_NAME AS name " +
  "FROM information_schema.VIEW_TABLE_USAGE " +
  "WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY 1, 2";

const routineRow = z.object({
  name: textish,
  returns: textish.nullable(),
  body: textish,
  deterministic: textish,
  dataAccess: textish,
  security: textish,
  comment: textish,
  definer: textish,
});
const paramRow = z.object({ mode: textish, name: textish.nullable(), type: textish });
const viewColumnRow = z.object({
  name: textish,
  type: textish,
  nullable: textish,
  comment: textish,
});
const usageRow = z.object({ schema: textish, name: textish, type: textish.nullable().optional() });

const PARAM_MODES: Record<string, "in" | "out" | "inout"> = {
  IN: "in",
  OUT: "out",
  INOUT: "inout",
};

const DEFINITION_NOTE =
  "The server didn't return the definition. Reading it needs you to be the routine's definer or to have a privilege such as SHOW_ROUTINE.";

/** The `Create …` column of a `SHOW CREATE` result; null when the server withholds it. */
function createText(result: SqlResult, column: string): string | null {
  const index = result.columns.indexOf(column);
  const value = result.rows[0]?.[index];
  return value === null || value === undefined ? null : textish.parse(value);
}

function target(db: string, name: string): string {
  return `${quoteIdent("mysql", db)}.${quoteIdent("mysql", name)}`;
}

export async function readMysqlRoutine(
  sql: SqlClient,
  db: string,
  ref: RoutineRef,
): Promise<RoutineDetails> {
  const type = ref.kind.toUpperCase();
  const [row] = parseRows(routineRow, await sql.query(ROUTINE_SQL, [db, ref.name, type]));
  if (row === undefined) {
    throw new SchemaError("not_found", `The ${ref.kind} ${ref.name} doesn't exist.`);
  }
  const params = parseRows(paramRow, await sql.query(PARAMS_SQL, [db, row.name, type]));
  const shown = await sql.execute(`SHOW CREATE ${type} ${target(db, row.name)}`);
  const column = ref.kind === "procedure" ? "Create Procedure" : "Create Function";
  const definition = createText(shown, column);
  const body = {
    ref: { schema: null, kind: ref.kind, name: row.name, args: null },
    params: params.map((param) => ({
      name: param.name,
      mode: PARAM_MODES[param.mode.toUpperCase()] ?? ("in" as const),
      type: param.type,
      default: null,
    })),
    returns: ref.kind === "function" ? row.returns : null,
    returnsSet: false,
    returnColumns: null,
    language: row.body,
    security:
      row.security.toUpperCase() === "INVOKER" ? ("invoker" as const) : ("definer" as const),
    deterministic: row.deterministic.toUpperCase() === "YES",
    volatility: null,
    dataAccess: row.dataAccess,
    comment: row.comment,
    owner: row.definer,
    definition,
    definitionNote: definition === null ? DEFINITION_NOTE : null,
    trigger: false,
    managedTrigger: false,
  };
  const { definition: _definition, ref: _ref, ...signature } = body;
  const version = await definitionVersion({
    kind: ref.kind,
    name: row.name,
    args: null,
    definition,
    signature: JSON.stringify(signature),
  });
  return { ...body, version };
}

function usage(
  rows: readonly z.output<typeof usageRow>[],
  db: string,
  kind: (row: z.output<typeof usageRow>) => DependencyEntry["kind"],
): DependencyEntry[] {
  return rows.map((row) => ({
    kind: kind(row),
    schema: row.schema === db ? null : row.schema,
    name: row.name,
    args: null,
  }));
}

/** `usageTables`: VIEW_TABLE_USAGE and VIEW_ROUTINE_USAGE exist (MySQL 8.0.13+). */
export async function readMysqlView(
  sql: SqlClient,
  db: string,
  name: string,
  usageTables: boolean,
): Promise<ViewDetails> {
  const params = [db, name];
  const [row] = parseRows(z.object({ name: textish }), await sql.query(VIEW_SQL, params));
  if (row === undefined) throw new SchemaError("not_found", `The view ${name} doesn't exist.`);
  const columns = parseRows(viewColumnRow, await sql.query(VIEW_COLUMNS_SQL, params));
  const shown = await sql.execute(`SHOW CREATE VIEW ${target(db, row.name)}`);
  const definition = createText(shown, "Create View") ?? "";
  let dependencies: ViewDetails["dependencies"] = null;
  if (usageTables) {
    const tables = parseRows(usageRow, await sql.query(USES_TABLES_SQL, params));
    const routines = parseRows(usageRow, await sql.query(USES_ROUTINES_SQL, params));
    const users = parseRows(usageRow, await sql.query(USED_BY_SQL, params));
    dependencies = {
      uses: [
        ...usage(tables, db, (table) => (/VIEW/i.test(table.type ?? "") ? "view" : "table")),
        ...usage(routines, db, () => "function"),
      ],
      usedBy: usage(users, db, () => "view"),
    };
  }
  const body = {
    ref: { schema: null, table: row.name },
    materialized: false,
    populated: null,
    canRefreshConcurrently: false,
    columns: columns.map((column) => ({
      name: column.name,
      type: column.type,
      nullable: column.nullable.toUpperCase() === "YES",
      comment: column.comment,
    })),
    definition,
    generated: false,
    dependencies,
  };
  const version = await definitionVersion({
    kind: "view",
    name: row.name,
    args: null,
    definition,
    signature: JSON.stringify(body.columns),
  });
  return { ...body, version };
}
