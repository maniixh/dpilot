import type { Dialect, SchemaPreview, TableOp, TableRef } from "@dpilot/shared";
import { qualified, quoteIdent } from "../engines/dialect.ts";
import { identifierTooLong } from "./design-diff.ts";
import { SchemaError } from "./types.ts";

function preview(statement: string, reason: string | null): SchemaPreview {
  return {
    statements: [statement],
    warnings: [],
    destructive: reason !== null,
    destructiveReasons: reason === null ? [] : [reason],
  };
}

/** Rename, truncate and drop of one table; drops never cascade. */
export function buildTableOp(dialect: Dialect, ref: TableRef, op: TableOp): SchemaPreview {
  const table = qualified(dialect, ref);
  switch (op.kind) {
    case "rename": {
      if (op.to === ref.table) {
        throw new SchemaError("invalid_request", "Choose a different name.");
      }
      if (identifierTooLong(dialect, op.to)) {
        throw new SchemaError("invalid_request", `The name ${op.to} is too long.`);
      }
      const target = quoteIdent(dialect, op.to);
      return preview(
        dialect === "mysql"
          ? `RENAME TABLE ${table} TO ${target}`
          : `ALTER TABLE ${table} RENAME TO ${target}`,
        null,
      );
    }
    case "truncate":
      return preview(`TRUNCATE TABLE ${table}`, `Truncating ${ref.table} deletes all its rows.`);
    case "drop":
      return preview(
        `DROP TABLE ${table}`,
        `Dropping ${ref.table} deletes the table and its rows.`,
      );
  }
}
