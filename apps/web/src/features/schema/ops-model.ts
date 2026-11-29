import type { DatabaseOp, Dialect, SchemaOp } from "@dpilot/shared";
import {
  databaseHref,
  type ExplorerPath,
  newTableHref,
  parseTableTab,
  tableHref,
} from "../explorer/paths.ts";

/**
 * Where to go after a schema is dropped or renamed while one of its tables is on screen:
 * the database page for a drop, the same page under the new name for a rename. Null to stay.
 */
export function schemaOpRedirect(
  path: ExplorerPath | null,
  search: string,
  op: SchemaOp,
  where: { target: string; db: string },
): string | null {
  if (path === null || (path.kind !== "table" && path.kind !== "new-table")) return null;
  if (path.target !== where.target || path.db !== where.db) return null;
  if (op.kind === "create" || path.schema !== op.name) return null;
  if (op.kind === "drop") return databaseHref(where.target, where.db);
  if (path.kind === "new-table") return newTableHref(where.target, where.db, op.to);
  return tableHref(where.target, where.db, op.to, path.table, parseTableTab(search));
}

/** Dropping asks for the exact name, so a near-miss never matches. */
export const confirmNameMatches = (typed: string, name: string): boolean =>
  name !== "" && typed === name;

/** The statements as a script, for the SQL editor and the preview. */
export const scriptOf = (statements: readonly string[]): string =>
  statements.map((statement) => `${statement};`).join("\n\n");

export interface CreateDatabaseForm {
  name: string;
  charset: string;
  collation: string;
  encoding: string;
  locale: string;
}

const orNull = (value: string): string | null => (value === "" ? null : value);

export function createDatabaseOp(
  dialect: Dialect,
  form: CreateDatabaseForm,
): Extract<DatabaseOp, { kind: "create" }> {
  const mysql = dialect === "mysql";
  return {
    kind: "create",
    name: form.name.trim(),
    charset: mysql ? orNull(form.charset) : null,
    collation: mysql ? orNull(form.collation) : null,
    encoding: mysql ? null : orNull(form.encoding),
    locale: mysql ? null : orNull(form.locale),
  };
}
