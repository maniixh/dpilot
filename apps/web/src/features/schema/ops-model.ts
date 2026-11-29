import type { DatabaseOp, Dialect } from "@dpilot/shared";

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
