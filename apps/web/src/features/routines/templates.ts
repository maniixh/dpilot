import type { DefinitionKind, Dialect, EngineId } from "@dpilot/shared";

/** Plain lower-case names read the same unquoted; anything else is quoted. */
const PLAIN = /^[a-z_][a-z0-9_]*$/;

function quoteName(dialect: Dialect, name: string): string {
  if (PLAIN.test(name)) return name;
  const quote = dialect === "mysql" ? "`" : '"';
  return `${quote}${name.replaceAll(quote, quote + quote)}${quote}`;
}

/** The kinds a "New …" template exists for on the dialect: MySQL has no materialized views. */
export function templateKinds(dialect: Dialect): DefinitionKind[] {
  return dialect === "mysql"
    ? ["view", "procedure", "function"]
    : ["view", "materialized_view", "procedure", "function"];
}

const POSTGRES_PROCEDURES = 11;

export type NewDefinitionKind = "view" | "procedure" | "function";

/**
 * What the database and schema menus offer to create. PostgreSQL has procedures from 11, so
 * they're offered once the server's version is known to be at least that.
 */
export function newDefinitionKinds(
  engine: EngineId,
  version: string | undefined,
): NewDefinitionKind[] {
  if (engine !== "postgres") return ["view", "procedure", "function"];
  const major = Number.parseInt(version ?? "", 10);
  return major >= POSTGRES_PROCEDURES ? ["view", "procedure", "function"] : ["view", "function"];
}

const EXAMPLE_QUERY = "SELECT 1 AS id, 'example' AS label";

function mysqlTemplate(kind: DefinitionKind, name: string): string {
  switch (kind) {
    case "view":
      return `CREATE VIEW ${name}_view AS\n${EXAMPLE_QUERY}`;
    case "function":
      return [
        `CREATE FUNCTION ${name}_function(amount DECIMAL(10,2), rate DECIMAL(5,2))`,
        "RETURNS DECIMAL(12,2)",
        "DETERMINISTIC",
        "BEGIN",
        "  RETURN amount * (1 + rate / 100);",
        "END",
      ].join("\n");
    case "procedure":
      return [
        `CREATE PROCEDURE ${name}_procedure(IN min_amount DECIMAL(10,2), OUT how_many INT)`,
        "BEGIN",
        "  SELECT 0 INTO how_many;",
        "  SELECT min_amount AS min_amount, how_many AS how_many;",
        "END",
      ].join("\n");
    case "materialized_view":
      throw new Error("MySQL has no materialized views.");
  }
}

function postgresTemplate(kind: DefinitionKind, name: string): string {
  switch (kind) {
    case "view":
      return `CREATE VIEW ${name}_view AS\n${EXAMPLE_QUERY}`;
    case "materialized_view":
      return `CREATE MATERIALIZED VIEW ${name}_materialized_view AS\n${EXAMPLE_QUERY}\nWITH DATA`;
    case "function":
      return [
        `CREATE FUNCTION ${name}_function(amount numeric, rate numeric DEFAULT 21)`,
        "RETURNS numeric",
        "LANGUAGE plpgsql",
        "IMMUTABLE",
        "AS $$",
        "BEGIN",
        "  RETURN amount * (1 + rate / 100);",
        "END;",
        "$$",
      ].join("\n");
    case "procedure":
      return [
        `CREATE PROCEDURE ${name}_procedure(IN min_amount numeric)`,
        "LANGUAGE plpgsql",
        "AS $$",
        "BEGIN",
        "  RAISE NOTICE 'Called with %', min_amount;",
        "END;",
        "$$",
      ].join("\n");
  }
}

/**
 * The starting text for a new view or routine. It is plain `CREATE` (the server refuses
 * `OR REPLACE` on a create), qualified with the open database or schema, uses named parameters
 * (bind placeholders are refused), and on MySQL has a `BEGIN … END` body without `DELIMITER`.
 */
export function definitionTemplate(
  dialect: Dialect,
  kind: DefinitionKind,
  db: string,
  schema: string | null,
): string {
  if (dialect === "mysql") return mysqlTemplate(kind, `${quoteName(dialect, db)}.new`);
  // PostgreSQL names must be schema-qualified; with none open, the server uses public.
  return postgresTemplate(kind, `${quoteName(dialect, schema ?? "public")}.new`);
}
