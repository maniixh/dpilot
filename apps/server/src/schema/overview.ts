import {
  type ColumnDesign,
  type DefaultValue,
  type ForeignKeyDesign,
  type IndexDesign,
  M5_LIMITS,
  type OverviewForeignKey,
  type OverviewTable,
  type SchemaOverview,
} from "@dpilot/shared";
import { SchemaError } from "./types.ts";
import { overviewVersion } from "./version.ts";

/** A column default as SQL would write it; null when there is none. */
export function defaultText(value: DefaultValue): string | null {
  switch (value.kind) {
    case "none":
      return null;
    case "null":
      return "NULL";
    case "literal":
      return `'${value.text.replaceAll("'", "''")}'`;
    case "expression":
      return value.sql;
  }
}

const count = (value: number) => value.toLocaleString("en-US");

/** Refuses an overview past the limits before its columns are read. */
export function checkOverviewLimits(where: string, tables: number, columns: number): void {
  const over =
    tables > M5_LIMITS.overviewTables
      ? `${count(tables)} tables`
      : columns > M5_LIMITS.overviewColumns
        ? `${count(columns)} columns`
        : null;
  if (over === null) return;
  const tablesMax = count(M5_LIMITS.overviewTables);
  const columnsMax = count(M5_LIMITS.overviewColumns);
  const message = `${where} has ${over}. The overview reads up to ${tablesMax} tables and ${columnsMax} columns.`;
  throw new SchemaError("unsupported", message, null, null, message);
}

export function groupByTable<T>(rows: readonly T[], table: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = table(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

export interface OverviewTableParts {
  schema: string | null;
  name: string;
  kind: OverviewTable["kind"];
  comment: string;
  columns: readonly ColumnDesign[];
  primaryKey: { name: string; columns: string[] } | null;
  indexes: readonly IndexDesign[];
}

/** One table of the overview, from the same column and index readings M4's designer uses. */
export function overviewTable(parts: OverviewTableParts): OverviewTable {
  const pk = parts.primaryKey?.columns ?? [];
  const primary = parts.primaryKey
    ? [{ name: parts.primaryKey.name, columns: pk, unique: true, primary: true }]
    : [];
  return {
    schema: parts.schema,
    name: parts.name,
    kind: parts.kind,
    comment: parts.comment,
    columns: parts.columns.map((column) => ({
      name: column.name,
      type: column.type,
      nullable: column.nullable,
      default: defaultText(column.default),
      comment: column.comment,
      pk: pk.includes(column.name) ? pk.indexOf(column.name) + 1 : null,
    })),
    indexes: [
      ...primary,
      ...parts.indexes.map((index) => ({
        name: index.name,
        columns: index.parts.map((part) => ("column" in part ? part.column : part.expression)),
        unique: index.unique,
        primary: false,
      })),
    ],
  };
}

export function overviewForeignKey(
  schema: string | null,
  table: string,
  key: ForeignKeyDesign,
): OverviewForeignKey {
  const { name, columns, refSchema, refTable, refColumns, onDelete, onUpdate } = key;
  return { name, schema, table, columns, refSchema, refTable, refColumns, onDelete, onUpdate };
}

export async function finishOverview(
  body: Omit<SchemaOverview, "version">,
): Promise<SchemaOverview> {
  return { ...body, version: await overviewVersion(body) };
}
