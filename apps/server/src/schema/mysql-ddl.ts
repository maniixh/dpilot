import type {
  DraftColumn,
  DraftForeignKey,
  DraftIndex,
  FkAction,
  IncomingForeignKey,
  IndexPart,
  SchemaFeatures,
  SchemaPreview,
  TableDesign,
  TableDraft,
  TableOptions,
  TableRef,
} from "@dpilot/shared";
import { qualified, quoteIdent } from "../engines/dialect.ts";
import type { Change } from "./design-diff.ts";
import { hexLiteral, type LiteralMode, quoteLiteral } from "./literals.ts";
import { parseType } from "./type-grammar.ts";
import { isLosslessWidening } from "./type-widening.ts";
import { SchemaError } from "./types.ts";

export interface MysqlDdlContext {
  /** The table's current reference; a `rename_table` change overrides it with `from`. */
  ref: TableRef;
  draft: TableDraft;
  original: TableDesign | null;
  literal: LiteralMode;
  features: SchemaFeatures;
  incoming: IncomingForeignKey[];
  /** Check constraints are dropped with `DROP CHECK` on MySQL and `DROP CONSTRAINT` on MariaDB. */
  flavor: "mysql" | "mariadb";
}

const FK_ACTIONS: Record<FkAction, string> = {
  no_action: "NO ACTION",
  restrict: "RESTRICT",
  cascade: "CASCADE",
  set_null: "SET NULL",
  set_default: "SET DEFAULT",
};

const PLAIN_WORD = /^[A-Za-z0-9_]+$/;
const CURRENT_TIMESTAMP = /^(?:current_timestamp|now|localtime|localtimestamp)(?:\(\d?\))?$/i;
const BINARY_TYPE = /^(?:binary|varbinary|tinyblob|blob|mediumblob|longblob)\b/;
const encoder = new TextEncoder();

function invalid(message: string): SchemaError {
  return new SchemaError("invalid_request", message);
}

function unsupported(message: string): SchemaError {
  return new SchemaError("unsupported", message);
}

function ident(name: string): string {
  if (name === "" || name.includes("\0")) throw invalid("A name is empty or contains a NUL");
  return quoteIdent("mysql", name);
}

function table(ref: TableRef): string {
  if (ref.table.includes("\0") || ref.schema?.includes("\0")) throw invalid("A name has a NUL");
  return qualified("mysql", ref);
}

/** User-authored SQL (expressions) goes in as written, apart from NUL which no parser accepts. */
function raw(text: string): string {
  if (text.includes("\0")) throw invalid("An expression contains a NUL");
  return text.trim();
}

function word(what: string, text: string): string {
  if (!PLAIN_WORD.test(text)) throw invalid(`The ${what} "${text}" is not a valid name`);
  return text;
}

function literal(mode: LiteralMode, text: string): string {
  const escapesNul = mode.dialect === "mysql" && mode.backslashEscapes;
  if (text.includes("\0") && !escapesNul) throw invalid("Text with a NUL cannot be quoted here");
  return quoteLiteral(mode, text);
}

/** Canonical type text, refused when it holds a character that quoted enum values cannot carry. */
function typeText(column: DraftColumn): string {
  const parsed = parseType("mysql", column.type, new Set());
  if (!parsed.ok) throw invalid(`Column "${column.name}": ${parsed.message}`);
  if (parsed.canonical.includes("\\") || parsed.canonical.includes("\0")) {
    throw invalid(`Column "${column.name}": backslashes and NUL are not allowed in type values`);
  }
  return parsed.canonical;
}

function defaultClause(column: DraftColumn, mode: LiteralMode, type: string): string | null {
  const value = column.default;
  switch (value.kind) {
    case "none":
      return null;
    case "null":
      return "DEFAULT NULL";
    case "literal":
      return BINARY_TYPE.test(type)
        ? `DEFAULT ${hexLiteral("mysql", encoder.encode(value.text))}`
        : `DEFAULT ${literal(mode, value.text)}`;
    case "expression": {
      const sql = raw(value.sql);
      return CURRENT_TIMESTAMP.test(sql) ? `DEFAULT ${sql}` : `DEFAULT (${sql})`;
    }
  }
}

function onUpdateClause(column: DraftColumn): string | null {
  if (column.onUpdate === null) return null;
  const text = column.onUpdate.trim();
  if (!CURRENT_TIMESTAMP.test(text)) {
    throw invalid(`Column "${column.name}": ON UPDATE must be CURRENT_TIMESTAMP`);
  }
  return `ON UPDATE ${text}`;
}

/** Restates every attribute, so MODIFY never resets something the user did not touch. */
export function columnDefinition(
  column: DraftColumn,
  mode: LiteralMode,
  flavor: MysqlDdlContext["flavor"],
): string {
  const type = typeText(column);
  const generated = column.generated;
  const parts = [type];
  if (column.collation !== null) parts.push(`COLLATE ${word("collation", column.collation)}`);
  if (generated !== null) {
    const kind = generated.kind === "stored" ? "STORED" : "VIRTUAL";
    parts.push(`GENERATED ALWAYS AS (${raw(generated.expression)}) ${kind}`);
  }
  // MariaDB rejects NULL / NOT NULL on generated columns.
  if (generated === null || flavor === "mysql") parts.push(column.nullable ? "NULL" : "NOT NULL");
  if (generated === null) {
    parts.push(defaultClause(column, mode, type) ?? "");
    parts.push(onUpdateClause(column) ?? "");
  }
  if (column.autoIncrement === "auto_increment") parts.push("AUTO_INCREMENT");
  else if (column.autoIncrement !== "none") {
    throw unsupported(`Column "${column.name}": identity columns are not available on MySQL`);
  }
  if (column.invisible) parts.push("INVISIBLE");
  if (column.comment !== "") parts.push(`COMMENT ${literal(mode, column.comment)}`);
  return parts.filter((part) => part !== "").join(" ");
}

function position(column: DraftColumn): string {
  if (column.after === null) return "";
  return column.after === "first" ? " FIRST" : ` AFTER ${ident(column.after)}`;
}

function indexPart(part: IndexPart): string {
  if ("expression" in part) return `(${raw(part.expression)})`;
  const length = part.length === null ? "" : `(${part.length}`.concat(")");
  return `${ident(part.column)}${length}${part.direction === "desc" ? " DESC" : ""}`;
}

function indexClause(index: DraftIndex): string {
  const parts = index.parts.map(indexPart).join(", ");
  switch (index.method) {
    case "fulltext":
      return `FULLTEXT INDEX ${ident(index.name)} (${parts})`;
    case "spatial":
      return `SPATIAL INDEX ${ident(index.name)} (${parts})`;
    case "btree":
    case "hash": {
      const unique = index.unique ? "UNIQUE " : "";
      const using = index.method === "hash" ? " USING HASH" : "";
      return `${unique}INDEX ${ident(index.name)} (${parts})${using}`;
    }
    default:
      throw unsupported(`Index "${index.name}": ${index.method} indexes are not available`);
  }
}

function foreignKeyClause(fk: DraftForeignKey): string {
  const refTable = table({ schema: fk.refSchema, table: fk.refTable });
  const columns = fk.columns.map(ident).join(", ");
  const refColumns = fk.refColumns.map(ident).join(", ");
  const actions = [
    fk.onDelete === "no_action" ? "" : ` ON DELETE ${FK_ACTIONS[fk.onDelete]}`,
    fk.onUpdate === "no_action" ? "" : ` ON UPDATE ${FK_ACTIONS[fk.onUpdate]}`,
  ].join("");
  const head = `CONSTRAINT ${ident(fk.name)} FOREIGN KEY (${columns})`;
  return `${head} REFERENCES ${refTable} (${refColumns})${actions}`;
}

function checkClause(name: string, expression: string, features: SchemaFeatures): string {
  if (!features.checks) throw unsupported("This server does not enforce CHECK constraints");
  return `CONSTRAINT ${ident(name)} CHECK (${raw(expression)})`;
}

function primaryKeyClause(columns: readonly string[]): string {
  return `PRIMARY KEY (${columns.map(ident).join(", ")})`;
}

function optionClauses(options: Partial<TableOptions>): string[] {
  const clauses: string[] = [];
  if (options.engine) clauses.push(`ENGINE = ${word("storage engine", options.engine)}`);
  if (options.collation) clauses.push(`COLLATE = ${word("collation", options.collation)}`);
  if (options.autoIncrement) {
    if (!/^\d+$/.test(options.autoIncrement)) throw invalid("AUTO_INCREMENT must be a number");
    clauses.push(`AUTO_INCREMENT = ${options.autoIncrement}`);
  }
  return clauses;
}

function checkFeatures(column: DraftColumn, features: SchemaFeatures): void {
  if (column.generated?.kind === "virtual" && !features.virtualGenerated) {
    throw unsupported(`Column "${column.name}": virtual generated columns need a newer server`);
  }
}

function createTable(ctx: MysqlDdlContext, draft: TableDraft): string {
  const lines: string[] = [];
  for (const column of draft.columns) {
    checkFeatures(column, ctx.features);
    lines.push(`${ident(column.name)} ${columnDefinition(column, ctx.literal, ctx.flavor)}`);
  }
  if (draft.primaryKey !== null) lines.push(primaryKeyClause(draft.primaryKey.columns));
  for (const index of draft.indexes) lines.push(indexClause(index));
  for (const check of draft.checks)
    lines.push(checkClause(check.name, check.expression, ctx.features));
  for (const fk of draft.foreignKeys) lines.push(foreignKeyClause(fk));
  const options = optionClauses(draft.options);
  if (draft.comment !== "") options.push(`COMMENT = ${literal(ctx.literal, draft.comment)}`);
  const tail = options.length > 0 ? ` ${options.join(" ")}` : "";
  return `CREATE TABLE ${table(draft.ref)} (\n  ${lines.join(",\n  ")}\n)${tail}`;
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

function incomingWarnings(ctx: MysqlDdlContext, dropped: string): string[] {
  const lowered = dropped.toLowerCase();
  const count = ctx.incoming.filter((fk) =>
    fk.refColumns.some((column) => column.toLowerCase() === lowered),
  ).length;
  if (count === 0) return [];
  const noun = plural(
    count,
    "foreign key in another table references",
    "foreign keys in other tables reference",
  );
  return [`${count} ${noun} column "${dropped}".`];
}

function destructiveReason(change: Change): string | null {
  switch (change.kind) {
    case "drop_column":
      return `Dropping column "${change.column.name}" deletes its data.`;
    case "drop_index":
      return `Dropping index "${change.index.name}".`;
    case "drop_fk":
      return `Dropping foreign key "${change.foreignKey.name}".`;
    case "drop_check":
      return `Dropping check "${change.check.name}".`;
    case "alter_column":
      return alterReason(change);
    default:
      return null;
  }
}

function alterReason(change: Extract<Change, { kind: "alter_column" }>): string | null {
  const name = change.after.name;
  const retyped =
    change.changed.includes("type") &&
    !isLosslessWidening("mysql", change.before.type, change.after.type);
  if (retyped) return `Changing the type of "${name}" may lose data.`;
  if (change.changed.includes("nullable") && !change.after.nullable) {
    return `Making "${name}" NOT NULL fails or changes rows that hold NULL.`;
  }
  const removedAuto =
    change.changed.includes("autoIncrement") && change.after.autoIncrement === "none";
  return removedAuto ? `Removing auto-increment from "${name}".` : null;
}

interface Phases {
  drops: string[];
  main: string[];
  foreignKeyAdds: string[];
}

function addColumnClauses(
  ctx: MysqlDdlContext,
  changes: readonly Change[],
  renames: Map<string, string>,
  clauses: string[],
): void {
  const alteredTo = new Set<string>();
  for (const change of changes) {
    if (change.kind !== "alter_column") continue;
    checkFeatures(change.after, ctx.features);
    alteredTo.add(change.after.name);
    const definition = `${columnDefinition(change.after, ctx.literal, ctx.flavor)}${position(change.after)}`;
    const from = [...renames].find(([, to]) => to === change.after.name)?.[0];
    clauses.push(
      from === undefined
        ? `MODIFY COLUMN ${ident(change.after.name)} ${definition}`
        : `CHANGE COLUMN ${ident(from)} ${ident(change.after.name)} ${definition}`,
    );
  }
  for (const [from, to] of renames) {
    if (alteredTo.has(to)) continue;
    const column = ctx.draft.columns.find((candidate) => candidate.name === to);
    if (ctx.features.renameColumn || column === undefined) {
      clauses.push(`RENAME COLUMN ${ident(from)} TO ${ident(to)}`);
    } else {
      const definition = columnDefinition(column, ctx.literal, ctx.flavor);
      clauses.push(`CHANGE COLUMN ${ident(from)} ${ident(to)} ${definition}`);
    }
  }
}

function collectPhases(ctx: MysqlDdlContext, changes: readonly Change[]): Phases {
  const phases: Phases = { drops: [], main: [], foreignKeyAdds: [] };
  const renames = new Map<string, string>();
  for (const change of changes) {
    if (change.kind === "rename_column") renames.set(change.from, change.to);
  }

  for (const change of changes) {
    if (change.kind === "drop_fk") {
      phases.drops.push(`DROP FOREIGN KEY ${ident(change.foreignKey.name)}`);
    }
  }

  const main = phases.main;
  for (const change of changes) {
    if (change.kind === "drop_index") main.push(`DROP INDEX ${ident(change.index.name)}`);
  }
  for (const change of changes) {
    if (change.kind === "drop_check") {
      if (!ctx.features.checks) throw unsupported("This server does not enforce CHECK constraints");
      const keyword = ctx.flavor === "mariadb" ? "CONSTRAINT" : "CHECK";
      main.push(`DROP ${keyword} ${ident(change.check.name)}`);
    }
  }
  for (const change of changes) {
    if (change.kind === "drop_primary_key") main.push("DROP PRIMARY KEY");
  }
  for (const change of changes) {
    if (change.kind === "drop_column") main.push(`DROP COLUMN ${ident(change.column.name)}`);
  }
  addColumnClauses(ctx, changes, renames, main);
  for (const change of changes) {
    if (change.kind !== "add_column") continue;
    checkFeatures(change.column, ctx.features);
    const definition = columnDefinition(change.column, ctx.literal, ctx.flavor);
    main.push(`ADD COLUMN ${ident(change.column.name)} ${definition}${position(change.column)}`);
  }
  for (const change of changes) {
    if (change.kind === "add_primary_key") {
      main.push(`ADD ${primaryKeyClause(change.primaryKey.columns)}`);
    }
  }
  for (const change of changes) {
    if (change.kind === "rename_index") {
      main.push(`RENAME INDEX ${ident(change.from)} TO ${ident(change.to)}`);
    }
  }
  for (const change of changes) {
    if (change.kind === "add_index") main.push(`ADD ${indexClause(change.index)}`);
  }
  for (const change of changes) {
    if (change.kind === "add_check") {
      main.push(`ADD ${checkClause(change.check.name, change.check.expression, ctx.features)}`);
    }
  }
  for (const change of changes) {
    if (change.kind === "table_comment")
      main.push(`COMMENT = ${literal(ctx.literal, change.comment)}`);
    if (change.kind === "table_options") main.push(...optionClauses(change.options));
  }
  for (const change of changes) {
    if (change.kind === "add_fk")
      phases.foreignKeyAdds.push(`ADD ${foreignKeyClause(change.foreignKey)}`);
  }
  return phases;
}

export function buildMysql(changes: Change[], ctx: MysqlDdlContext): SchemaPreview {
  const warnings: string[] = [];
  const reasons: string[] = [];
  for (const change of changes) {
    const reason = destructiveReason(change);
    if (reason !== null) reasons.push(reason);
    if (change.kind === "drop_column") warnings.push(...incomingWarnings(ctx, change.column.name));
  }

  const create = changes.find((change) => change.kind === "create_table");
  if (create) {
    return {
      statements: [createTable(ctx, create.draft)],
      warnings,
      destructive: false,
      destructiveReasons: [],
    };
  }

  const rename = changes.find((change) => change.kind === "rename_table");
  const current = rename ? rename.from : ctx.ref;
  const phases = collectPhases(ctx, changes);

  const statements: string[] = [];
  const alter = (clauses: string[]) => {
    if (clauses.length > 0) statements.push(`ALTER TABLE ${table(current)} ${clauses.join(", ")}`);
  };
  alter(phases.drops);
  alter(phases.main);
  alter(phases.foreignKeyAdds);
  if (rename) alter([`RENAME TO ${table(rename.to)}`]);
  return {
    statements,
    warnings,
    destructive: reasons.length > 0,
    destructiveReasons: reasons,
  };
}
