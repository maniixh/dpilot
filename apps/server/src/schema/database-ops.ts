import type { DatabaseOp, Dialect, SchemaOp, SchemaPreview } from "@dpilot/shared";
import { quoteIdent } from "../engines/dialect.ts";
import { identifierTooLong } from "./design-diff.ts";
import { type LiteralMode, quoteLiteral } from "./literals.ts";
import { SchemaError } from "./types.ts";

export interface DatabaseOpContext {
  /** The database the connection is configured to use; it can't be dropped or renamed. */
  current: string | null;
  /** Whether the engine accepts `DROP DATABASE ... WITH (FORCE)`. */
  forceSupported: boolean;
}

const PROTECTED: Record<Dialect, readonly string[]> = {
  mysql: ["information_schema", "mysql", "performance_schema", "sys"],
  postgres: ["postgres", "template0", "template1"],
};

function invalid(message: string): SchemaError {
  return new SchemaError("invalid_request", message);
}

function preview(statement: string, reason: string | null, warnings: string[] = []): SchemaPreview {
  return {
    statements: [statement],
    warnings,
    destructive: reason !== null,
    destructiveReasons: reason === null ? [] : [reason],
  };
}

function checkName(dialect: Dialect, name: string): void {
  if (name.trim() === "") throw invalid("The name is empty.");
  if (identifierTooLong(dialect, name)) throw invalid(`The name ${name} is too long.`);
}

function refuseProtected(dialect: Dialect, name: string, context: DatabaseOpContext): void {
  // MySQL database names are case-insensitive on some servers (lower_case_table_names).
  const same = (a: string, b: string) =>
    dialect === "mysql" ? a.toLowerCase() === b.toLowerCase() : a === b;
  if (context.current !== null && same(name, context.current)) {
    throw invalid(`${name} is the database this connection uses, so it can't be changed here.`);
  }
  if (PROTECTED[dialect].includes(name.toLowerCase())) {
    throw invalid(`${name} is a system database and can't be changed.`);
  }
}

function mysqlOptions(
  charset: string | null,
  collation: string | null,
  literal: LiteralMode,
): string {
  const parts: string[] = [];
  if (charset !== null) parts.push(`CHARACTER SET ${quoteLiteral(literal, charset)}`);
  if (collation !== null) parts.push(`COLLATE ${quoteLiteral(literal, collation)}`);
  return parts.map((part) => ` ${part}`).join("");
}

function postgresCreateOptions(
  encoding: string | null,
  locale: string | null,
  literal: LiteralMode,
): string {
  const parts = ["TEMPLATE template0"];
  if (encoding !== null) parts.push(`ENCODING ${quoteLiteral(literal, encoding)}`);
  if (locale !== null) {
    parts.push(`LC_COLLATE ${quoteLiteral(literal, locale)}`);
    parts.push(`LC_CTYPE ${quoteLiteral(literal, locale)}`);
  }
  return ` ${parts.join(" ")}`;
}

function unsupported(reason: string): SchemaError {
  return new SchemaError("unsupported", reason, null, null, reason);
}

/** Create, alter, rename and drop of one database; drops never run without a typed name. */
export function buildDatabaseOp(
  dialect: Dialect,
  op: DatabaseOp,
  literal: LiteralMode,
  context: DatabaseOpContext,
): SchemaPreview {
  const name = quoteIdent(dialect, op.name);
  switch (op.kind) {
    case "create": {
      checkName(dialect, op.name);
      const options =
        dialect === "mysql"
          ? mysqlOptions(op.charset, op.collation, literal)
          : postgresCreateOptions(op.encoding, op.locale, literal);
      return preview(`CREATE DATABASE ${name}${options}`, null);
    }
    case "alter": {
      if (dialect === "postgres") {
        throw unsupported("Postgres databases can only be renamed.");
      }
      refuseProtected(dialect, op.name, context);
      if (op.charset === null && op.collation === null) {
        throw invalid("Choose a character set or a collation.");
      }
      return preview(
        `ALTER DATABASE ${name}${mysqlOptions(op.charset, op.collation, literal)}`,
        null,
      );
    }
    case "rename": {
      if (dialect === "mysql") throw unsupported("MySQL can't rename a database.");
      refuseProtected(dialect, op.name, context);
      checkName(dialect, op.to);
      if (op.to === op.name) throw invalid("Choose a different name.");
      return preview(`ALTER DATABASE ${name} RENAME TO ${quoteIdent(dialect, op.to)}`, null);
    }
    case "drop": {
      refuseProtected(dialect, op.name, context);
      if (op.confirmName !== op.name) {
        throw invalid("Type the database name to confirm the drop.");
      }
      const reason = `Dropping ${op.name} deletes the database and everything in it.`;
      if (dialect !== "postgres" || !op.force) return preview(`DROP DATABASE ${name}`, reason);
      if (context.forceSupported) return preview(`DROP DATABASE ${name} WITH (FORCE)`, reason);
      return preview(`DROP DATABASE ${name}`, reason, [
        "Disconnecting other sessions needs Postgres 13 or newer, so the drop fails while " +
          "other sessions are connected.",
      ]);
    }
  }
}

/** Create, rename and drop of one Postgres schema; drops never cascade. */
export function buildSchemaOp(op: SchemaOp): SchemaPreview {
  const name = quoteIdent("postgres", op.name);
  switch (op.kind) {
    case "create":
      checkName("postgres", op.name);
      return preview(`CREATE SCHEMA ${name}`, null);
    case "rename":
      refuseSystemSchema(op.name);
      checkName("postgres", op.to);
      if (op.to === op.name) throw invalid("Choose a different name.");
      return preview(`ALTER SCHEMA ${name} RENAME TO ${quoteIdent("postgres", op.to)}`, null);
    case "drop":
      refuseSystemSchema(op.name);
      if (op.confirmName !== op.name) throw invalid("Type the schema name to confirm the drop.");
      return preview(
        `DROP SCHEMA ${name}`,
        `Dropping ${op.name} deletes the schema; it must be empty.`,
      );
  }
}

function refuseSystemSchema(name: string): void {
  const lower = name.toLowerCase();
  if (lower === "information_schema" || lower.startsWith("pg_")) {
    throw invalid(`${name} is a system schema and can't be changed.`);
  }
}
