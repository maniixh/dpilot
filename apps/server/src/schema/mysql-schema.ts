import type {
  CheckDesign,
  ColumnDesign,
  DefaultValue,
  EngineId,
  FkAction,
  ForeignKeyDesign,
  IncomingForeignKey,
  IndexDesign,
  IndexPart,
  PrimaryKeyDesign,
  SchemaOptions,
  TableDesign,
  TableRef,
  TriggerDesign,
} from "@dpilot/shared";
import { z } from "zod";
import type { ConnectionConfig } from "../connections/types.ts";
import { qualified } from "../engines/dialect.ts";
import { numberish, parseRows, textish } from "../engines/rows.ts";
import type { AdapterContext, SqlClient, SqlClientFactory } from "../engines/types.ts";
import {
  clientCache,
  guardedSchema,
  runDefinitionStatements,
  runStatements,
} from "./catalog.ts";
import { schemaFeatures } from "./features.ts";
import type { LiteralMode } from "./literals.ts";
import { readMysqlOverview, readMysqlRoutinesSummary } from "./mysql-overview.ts";
import { readMysqlRoutine, readMysqlView } from "./mysql-routines.ts";
import { parseType, TYPE_NAMES } from "./type-grammar.ts";
import { type SchemaAdapter, SchemaError } from "./types.ts";
import { designVersion, triggerVersion } from "./version.ts";

export type MysqlEngine = Extract<EngineId, "mysql" | "mariadb">;

const TABLE_SQL =
  "SELECT TABLE_TYPE AS type, ENGINE AS engine, TABLE_COLLATION AS collation, " +
  "AUTO_INCREMENT AS autoIncrement, TABLE_COMMENT AS comment " +
  "FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?";
/** Shared with the overview, which reads every table of a database at once. */
export const COLUMNS_SELECT =
  "SELECT TABLE_NAME AS relation, COLUMN_NAME AS name, COLUMN_TYPE AS type, " +
  "DATA_TYPE AS dataType, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS defaultValue, " +
  "EXTRA AS extra, COLUMN_COMMENT AS comment, COLLATION_NAME AS collation, " +
  "GENERATION_EXPRESSION AS generation FROM information_schema.COLUMNS ";
const COLUMNS_SQL =
  `${COLUMNS_SELECT}WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION`;
const INDEX_COLUMNS =
  "TABLE_NAME AS relation, INDEX_NAME AS indexName, NON_UNIQUE AS nonUnique, " +
  "SEQ_IN_INDEX AS seq, COLUMN_NAME AS `column`, COLLATION AS collation, SUB_PART AS subPart, " +
  "INDEX_TYPE AS indexType, INDEX_COMMENT AS comment";
// Functional key parts and invisible indexes exist from MySQL 8.0.13.
export const INDEXES_SELECT = (functional: boolean) =>
  `SELECT ${INDEX_COLUMNS}, ${
    functional
      ? "EXPRESSION AS expression, IS_VISIBLE AS visible"
      : "NULL AS expression, NULL AS visible"
  } FROM information_schema.STATISTICS `;
const INDEXES_SQL = (functional: boolean) =>
  `${INDEXES_SELECT(functional)}WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ` +
  "ORDER BY INDEX_NAME, SEQ_IN_INDEX";
const CHECKS_SQL = (engine: MysqlEngine) =>
  engine === "mariadb"
    ? "SELECT CONSTRAINT_NAME AS name, CHECK_CLAUSE AS expression, `LEVEL` AS level " +
      "FROM information_schema.CHECK_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = ? AND TABLE_NAME = ? " +
      "ORDER BY CONSTRAINT_NAME"
    : "SELECT c.CONSTRAINT_NAME AS name, c.CHECK_CLAUSE AS expression, NULL AS level " +
      "FROM information_schema.CHECK_CONSTRAINTS c " +
      "JOIN information_schema.TABLE_CONSTRAINTS t ON t.CONSTRAINT_SCHEMA = c.CONSTRAINT_SCHEMA " +
      "AND t.CONSTRAINT_NAME = c.CONSTRAINT_NAME AND t.CONSTRAINT_TYPE = 'CHECK' " +
      "WHERE t.TABLE_SCHEMA = ? AND t.TABLE_NAME = ? ORDER BY c.CONSTRAINT_NAME";
export const FOREIGN_KEY_SELECT =
  "SELECT k.CONSTRAINT_NAME AS name, k.TABLE_SCHEMA AS fromSchema, k.TABLE_NAME AS fromTable, " +
  "k.ORDINAL_POSITION AS ord, k.COLUMN_NAME AS `column`, " +
  "k.REFERENCED_TABLE_SCHEMA AS refSchema, k.REFERENCED_TABLE_NAME AS refTable, " +
  "k.REFERENCED_COLUMN_NAME AS refColumn, r.UPDATE_RULE AS onUpdate, r.DELETE_RULE AS onDelete " +
  "FROM information_schema.KEY_COLUMN_USAGE k " +
  "JOIN information_schema.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA " +
  "AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME AND r.TABLE_NAME = k.TABLE_NAME ";
const OUTGOING_SQL = `${FOREIGN_KEY_SELECT}WHERE k.TABLE_SCHEMA = ? AND k.TABLE_NAME = ? AND k.REFERENCED_TABLE_NAME IS NOT NULL ORDER BY k.CONSTRAINT_NAME, k.ORDINAL_POSITION`;
const INCOMING_SQL = `${FOREIGN_KEY_SELECT}WHERE k.REFERENCED_TABLE_SCHEMA = ? AND k.REFERENCED_TABLE_NAME = ? ORDER BY k.TABLE_SCHEMA, k.TABLE_NAME, k.CONSTRAINT_NAME, k.ORDINAL_POSITION`;
const TRIGGERS_SQL =
  "SELECT TRIGGER_NAME AS name, EVENT_MANIPULATION AS event, ACTION_TIMING AS timing, " +
  "ACTION_STATEMENT AS body FROM information_schema.TRIGGERS " +
  "WHERE EVENT_OBJECT_SCHEMA = ? AND EVENT_OBJECT_TABLE = ? ORDER BY ACTION_TIMING, EVENT_MANIPULATION, ACTION_ORDER, TRIGGER_NAME";
const ENGINES_SQL =
  "SELECT ENGINE AS name FROM information_schema.ENGINES " +
  "WHERE SUPPORT IN ('YES', 'DEFAULT') ORDER BY ENGINE";
const CHARSETS_SQL =
  "SELECT CHARACTER_SET_NAME AS name, DEFAULT_COLLATE_NAME AS defaultCollation " +
  "FROM information_schema.CHARACTER_SETS ORDER BY CHARACTER_SET_NAME";
const COLLATIONS_SQL =
  "SELECT COLLATION_NAME AS name, CHARACTER_SET_NAME AS charset " +
  "FROM information_schema.COLLATIONS ORDER BY COLLATION_NAME";

const tableRow = z.object({
  type: textish,
  engine: textish.nullable(),
  collation: textish.nullable(),
  autoIncrement: textish.nullable(),
  comment: textish,
});
export const columnRow = z.object({
  name: textish,
  type: textish,
  dataType: textish,
  nullable: textish,
  defaultValue: textish.nullable(),
  extra: textish,
  comment: textish,
  collation: textish.nullable(),
  generation: textish.nullable(),
});
export const indexRow = z.object({
  indexName: textish,
  nonUnique: numberish,
  seq: numberish,
  column: textish.nullable(),
  collation: textish.nullable(),
  subPart: numberish.nullable(),
  indexType: textish,
  comment: textish.nullable(),
  expression: textish.nullable(),
  visible: textish.nullable(),
});
const checkRow = z.object({ name: textish, expression: textish, level: textish.nullable() });
export const foreignKeyRow = z.object({
  name: textish,
  fromSchema: textish,
  fromTable: textish,
  ord: numberish,
  column: textish,
  refSchema: textish,
  refTable: textish,
  refColumn: textish,
  onUpdate: textish,
  onDelete: textish,
});

const triggerRow = z.object({ name: textish, event: textish, timing: textish, body: textish });

export type MysqlColumnRow = z.output<typeof columnRow>;
export type MysqlIndexRow = z.output<typeof indexRow>;
export type MysqlForeignKeyRow = z.output<typeof foreignKeyRow>;

const SPATIAL_TYPES = new Set([
  "geometry",
  "point",
  "linestring",
  "polygon",
  "multipoint",
  "multilinestring",
  "multipolygon",
  "geometrycollection",
]);
const CURRENT_TIMESTAMP = /^(?:current_timestamp|now|localtime|localtimestamp)(?:\(\d?\))?$/i;
const NUMBER = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const ESCAPES: Record<string, string> = { n: "\n", r: "\r", t: "\t", "0": "\0", Z: "\x1a" };

function version(text: string): [number, number, number] | null {
  const match = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(text.replace(/^5\.5\.5-/, ""));
  return match ? [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)] : null;
}

/**
 * Functional key parts and invisible indexes arrived in MySQL 8.0.13, as did
 * VIEW_TABLE_USAGE and VIEW_ROUTINE_USAGE.
 */
export function isMysql8013(engine: MysqlEngine, serverVersion: string): boolean {
  const parts = version(serverVersion);
  if (engine !== "mysql" || !parts) return false;
  const [major, minor, patch] = parts;
  return major > 8 || (major === 8 && (minor > 0 || patch >= 13));
}

/** Reads a MariaDB `COLUMN_DEFAULT` string literal; its escapes are `''` and backslashes. */
function unquoteMariadb(text: string): string {
  const inner = text.slice(1, -1);
  let result = "";
  for (let i = 0; i < inner.length; i++) {
    const char = inner.charAt(i);
    const next = inner.charAt(i + 1);
    if (char === "'" && next === "'") {
      result += "'";
      i++;
    } else if (char === "\\" && next !== "") {
      result += ESCAPES[next] ?? next;
      i++;
    } else {
      result += char;
    }
  }
  return result;
}

function isQuoted(text: string): boolean {
  return text.length >= 2 && text.startsWith("'") && text.endsWith("'");
}

/** MySQL 8 backslash-escapes quotes and backslashes in the expressions it stores. */
function unescapeMysql(text: string, engine: MysqlEngine): string {
  return engine === "mysql" ? text.replace(/\\([\\'])/g, "$1") : text;
}

const BINARY_TYPES = new Set(["binary", "varbinary", "tinyblob", "blob", "mediumblob", "longblob"]);
const HEX_DEFAULT = /^0x[0-9a-f]*$/i;

/** MySQL 8 reports a binary column's literal default as `0x...`; null when it isn't one. */
function binaryDefaultBytes(row: MysqlColumnRow, engine: MysqlEngine): Uint8Array | null {
  const raw = row.defaultValue;
  const applies =
    engine === "mysql" &&
    raw !== null &&
    BINARY_TYPES.has(row.dataType.toLowerCase()) &&
    !/DEFAULT_GENERATED/i.test(row.extra) &&
    HEX_DEFAULT.test(raw);
  if (!applies) return null;
  const digits = raw.length % 2 === 0 ? raw.slice(2) : `0${raw.slice(2)}`;
  return Uint8Array.from(digits.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
}

function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

export function mysqlDefault(row: MysqlColumnRow, engine: MysqlEngine): DefaultValue {
  const raw = row.defaultValue;
  // Neither server tells an implicit default from DEFAULT NULL, so both read as none.
  if (raw === null || row.generation) return { kind: "none" };
  if (engine === "mariadb") {
    if (raw === "NULL") return { kind: "none" };
    if (isQuoted(raw)) return { kind: "literal", text: unquoteMariadb(raw) };
    if (NUMBER.test(raw)) return { kind: "literal", text: raw };
    return { kind: "expression", sql: raw };
  }
  const timestamp = ["datetime", "timestamp"].includes(row.dataType.toLowerCase());
  if (/DEFAULT_GENERATED/i.test(row.extra) || (timestamp && CURRENT_TIMESTAMP.test(raw))) {
    return { kind: "expression", sql: unescapeMysql(raw, engine) };
  }
  const bytes = binaryDefaultBytes(row, engine);
  const text = bytes && decodeUtf8(bytes);
  return { kind: "literal", text: text ?? raw };
}

function readOnlyReason(
  row: MysqlColumnRow,
  def: DefaultValue,
  engine: MysqlEngine,
): string | null {
  const dataType = row.dataType.toLowerCase();
  if (SPATIAL_TYPES.has(dataType)) return "Spatial columns can't be edited here.";
  if (/compressed/i.test(`${row.type} ${row.extra}`)) {
    return "Compressed columns can't be edited here.";
  }
  if (dataType === "bit" && def.kind === "literal") return "BIT defaults can't be edited here.";
  const bytes = binaryDefaultBytes(row, engine);
  if (bytes && decodeUtf8(bytes) === null) {
    return "Has a binary default that isn't text; edit it in the SQL editor";
  }
  if (!parseType("mysql", row.type, new Set()).ok) {
    return `The type ${row.type} isn't supported by the designer.`;
  }
  return null;
}

const COLUMN_CHECK_REASON = "Has a column-level CHECK; edit it in the SQL editor";

export function mysqlColumn(
  row: MysqlColumnRow,
  engine: MysqlEngine,
  columnCheck = false,
): ColumnDesign {
  const generatedKind = /\b(virtual|stored|persistent)\b/i.exec(row.extra)?.[1]?.toLowerCase();
  const generated =
    generatedKind && row.generation
      ? {
          kind: generatedKind === "virtual" ? ("virtual" as const) : ("stored" as const),
          expression: unescapeMysql(row.generation, engine),
        }
      : null;
  const def = mysqlDefault(row, engine);
  const reason = readOnlyReason(row, def, engine) ?? (columnCheck ? COLUMN_CHECK_REASON : null);
  return {
    name: row.name,
    type: row.type,
    nullable: row.nullable.toUpperCase() === "YES",
    default: def,
    comment: row.comment,
    collation: row.collation,
    generated,
    autoIncrement: /\bauto_increment\b/i.test(row.extra) ? "auto_increment" : "none",
    onUpdate: /on update\s+(\S+)/i.exec(row.extra)?.[1] ?? null,
    invisible: /\binvisible\b/i.test(row.extra),
    editable: reason === null,
    reason,
  };
}

const INDEX_METHODS: Record<string, IndexDesign["method"]> = {
  BTREE: "btree",
  HASH: "hash",
  FULLTEXT: "fulltext",
  SPATIAL: "spatial",
};

function indexPart(row: MysqlIndexRow, engine: MysqlEngine): IndexPart {
  if (row.column === null) return { expression: unescapeMysql(row.expression ?? "", engine) };
  return {
    column: row.column,
    direction: row.collation === "D" ? "desc" : "asc",
    length: row.subPart,
  };
}

function indexReason(rows: readonly MysqlIndexRow[]): string | null {
  const [first] = rows;
  if (!first) return null;
  const method = INDEX_METHODS[first.indexType.toUpperCase()];
  if (method === undefined) return `${first.indexType} indexes can't be edited here.`;
  if (method === "spatial") return "Spatial indexes can't be edited here.";
  if (first.visible?.toUpperCase() === "NO") return "Invisible indexes can't be edited here.";
  if (first.comment) return "Indexes with a comment can't be edited here.";
  if (rows.some((row) => row.column === null && row.collation === "D")) {
    return "Descending functional key parts can't be edited here.";
  }
  return null;
}

export function mysqlKeys(
  engine: MysqlEngine,
  rows: readonly MysqlIndexRow[],
): {
  primaryKey: PrimaryKeyDesign | null;
  indexes: IndexDesign[];
} {
  const groups = new Map<string, MysqlIndexRow[]>();
  for (const row of rows) groups.set(row.indexName, [...(groups.get(row.indexName) ?? []), row]);
  let primaryKey: PrimaryKeyDesign | null = null;
  const indexes: IndexDesign[] = [];
  for (const [name, group] of groups) {
    const ordered = [...group].sort((a, b) => a.seq - b.seq);
    if (name === "PRIMARY") {
      primaryKey = { name: null, columns: ordered.map((row) => row.column ?? "") };
      continue;
    }
    const reason = indexReason(ordered);
    const first = ordered[0];
    indexes.push({
      name,
      unique: first?.nonUnique === 0,
      method: INDEX_METHODS[first?.indexType.toUpperCase() ?? ""] ?? "btree",
      parts: ordered.map((row) => indexPart(row, engine)),
      predicate: null,
      fulltextConfig: null,
      editable: reason === null,
      reason,
    });
  }
  return { primaryKey, indexes };
}

const FK_ACTIONS: Record<string, FkAction> = {
  "NO ACTION": "no_action",
  RESTRICT: "restrict",
  CASCADE: "cascade",
  "SET NULL": "set_null",
  "SET DEFAULT": "set_default",
};

function fkAction(text: string): FkAction {
  return FK_ACTIONS[text.toUpperCase()] ?? "no_action";
}

function groupForeignKeys(rows: readonly MysqlForeignKeyRow[]): MysqlForeignKeyRow[][] {
  const groups = new Map<string, MysqlForeignKeyRow[]>();
  for (const row of rows) {
    const id = `${row.fromSchema}\0${row.fromTable}\0${row.name}`;
    groups.set(id, [...(groups.get(id) ?? []), row]);
  }
  return [...groups.values()].map((group) => [...group].sort((a, b) => a.ord - b.ord));
}

export function mysqlForeignKeys(rows: readonly MysqlForeignKeyRow[], db: string) {
  const foreignKeys: ForeignKeyDesign[] = [];
  for (const group of groupForeignKeys(rows)) {
    const [first] = group;
    if (!first) continue;
    foreignKeys.push({
      name: first.name,
      columns: group.map((row) => row.column),
      refSchema: first.refSchema === db ? null : first.refSchema,
      refTable: first.refTable,
      refColumns: group.map((row) => row.refColumn),
      onDelete: fkAction(first.onDelete),
      onUpdate: fkAction(first.onUpdate),
      editable: true,
      reason: null,
    });
  }
  return foreignKeys;
}

export function mysqlIncomingForeignKeys(
  rows: readonly MysqlForeignKeyRow[],
  db: string,
): IncomingForeignKey[] {
  return groupForeignKeys(rows).flatMap((group): IncomingForeignKey[] => {
    const [first] = group;
    if (!first) return [];
    return [
      {
        name: first.name,
        fromSchema: first.fromSchema === db ? null : first.fromSchema,
        fromTable: first.fromTable,
        columns: group.map((row) => row.column),
        refColumns: group.map((row) => row.refColumn),
      },
    ];
  });
}

export async function mysqlTriggers(
  rows: readonly z.output<typeof triggerRow>[],
): Promise<TriggerDesign[]> {
  return Promise.all(
    rows.map(async (row) => {
      const body = {
        name: row.name,
        timing: row.timing.toUpperCase() === "BEFORE" ? ("before" as const) : ("after" as const),
        events: [row.event.toLowerCase() as "insert" | "update" | "delete"],
        level: "row" as const,
        when: null,
        body: row.body,
        functionName: null,
        managed: false,
        editable: true,
        reason: null,
      };
      return { ...body, version: await triggerVersion(body) };
    }),
  );
}

export function createMysqlSchemaAdapter(
  config: ConnectionConfig,
  factory: SqlClientFactory,
  ctx: AdapterContext,
): SchemaAdapter {
  const engine: MysqlEngine = config.engine === "mariadb" ? "mariadb" : "mysql";
  const clients = clientCache(config, factory);
  let serverVersion: Promise<string> | null = null;

  const versionOf = (sql: SqlClient): Promise<string> => {
    serverVersion ??= sql
      .query("SELECT VERSION() AS version")
      .then((rows) => String(rows[0]?.version ?? ""));
    return serverVersion;
  };

  async function checks(
    sql: SqlClient,
    db: string,
    ref: TableRef,
  ): Promise<{ checks: CheckDesign[]; columnChecked: Set<string> }> {
    const features = schemaFeatures(engine, await versionOf(sql));
    const columnChecked = new Set<string>();
    if (!features.checks) return { checks: [], columnChecked };
    const rows = parseRows(checkRow, await sql.query(CHECKS_SQL(engine), [db, ref.table]));
    const tableChecks: CheckDesign[] = [];
    for (const row of rows) {
      // MODIFY drops a column-level check, so its column is locked rather than listed.
      if (row.level?.toLowerCase() === "column") {
        columnChecked.add(row.name.toLowerCase());
      } else {
        tableChecks.push({
          name: row.name,
          expression: unescapeMysql(row.expression, engine),
          editable: true,
          reason: null,
        });
      }
    }
    return { checks: tableChecks, columnChecked };
  }

  /** MySQL 8 caches table statistics, which would freeze the auto-increment counter. */
  async function readTable(sql: SqlClient, params: string[]) {
    const [major = 0] = version(await versionOf(sql)) ?? [];
    if (engine !== "mysql" || major < 8) return sql.query(TABLE_SQL, params);
    return sql.transaction(async (tx) => {
      await tx.execute("SET SESSION information_schema_stats_expiry = 0");
      return tx.query(TABLE_SQL, params);
    });
  }

  async function read(db: string, ref: TableRef): Promise<TableDesign> {
    const sql = clients.get(db);
    const params = [db, ref.table];
    const [table] = parseRows(tableRow, await readTable(sql, params));
    if (!table) throw new SchemaError("not_found", `Table ${ref.table} doesn't exist.`);
    if (table.type.toUpperCase().includes("VIEW")) {
      throw new SchemaError("unsupported", `${ref.table} is a view; only tables can be designed.`);
    }
    const functional = isMysql8013(engine, await versionOf(sql));
    const columns = parseRows(columnRow, await sql.query(COLUMNS_SQL, params));
    const keyRows = parseRows(indexRow, await sql.query(INDEXES_SQL(functional), params));
    const outgoing = parseRows(foreignKeyRow, await sql.query(OUTGOING_SQL, params));
    const incoming = parseRows(foreignKeyRow, await sql.query(INCOMING_SQL, params));
    const { primaryKey, indexes } = mysqlKeys(engine, keyRows);
    const { checks: tableChecks, columnChecked } = await checks(sql, db, ref);
    const body = {
      ref: { schema: null, table: ref.table },
      comment: table.comment,
      options: {
        engine: table.engine,
        collation: table.collation,
        autoIncrement: table.autoIncrement,
      },
      columns: columns.map((row) =>
        mysqlColumn(row, engine, columnChecked.has(row.name.toLowerCase())),
      ),
      primaryKey,
      indexes,
      checks: tableChecks,
      foreignKeys: mysqlForeignKeys(outgoing, db),
      incomingForeignKeys: mysqlIncomingForeignKeys(incoming, db),
    };
    const triggers = parseRows(triggerRow, await sql.query(TRIGGERS_SQL, params));
    return {
      ...body,
      triggers: await mysqlTriggers(triggers),
      version: await designVersion(body),
    };
  }

  return {
    design: (db, ref) => guardedSchema(config, ctx, () => read(db, ref)),
    ddl: (db, ref) =>
      guardedSchema(config, ctx, async () => {
        const sql = clients.get(db);
        const target = qualified("mysql", { schema: null, table: ref.table });
        const result = await sql.execute(`SHOW CREATE TABLE ${target}`);
        return `${String(result.rows[0]?.[1] ?? "")};\n`;
      }),
    options: (db) =>
      guardedSchema(config, ctx, async (): Promise<SchemaOptions> => {
        const sql = clients.get(db);
        const engines = parseRows(z.object({ name: textish }), await sql.query(ENGINES_SQL));
        const charsets = parseRows(
          z.object({ name: textish, defaultCollation: textish }),
          await sql.query(CHARSETS_SQL),
        );
        const collations = parseRows(
          z.object({ name: textish, charset: textish.nullable() }),
          await sql.query(COLLATIONS_SQL),
        );
        return {
          engines: engines.map((row) => row.name),
          charsets,
          collations,
          types: [...TYPE_NAMES.mysql],
          fulltextConfigs: [],
          features: schemaFeatures(engine, await versionOf(sql)),
        };
      }),
    literalMode: (db) =>
      guardedSchema(config, ctx, async (): Promise<LiteralMode> => {
        const [row] = await clients.get(db).query("SELECT @@sql_mode AS mode");
        const mode = String(row?.mode ?? "");
        return { dialect: "mysql", backslashEscapes: !/NO_BACKSLASH_ESCAPES/i.test(mode) };
      }),
    run: (db, statements, atomic) =>
      runStatements(config, ctx, clients.get(db), statements, atomic),
    routine: (db, ref) =>
      guardedSchema(config, ctx, () => readMysqlRoutine(clients.get(db), db, ref)),
    view: (db, ref) =>
      guardedSchema(config, ctx, async () => {
        const sql = clients.get(db);
        const usageTables = isMysql8013(engine, await versionOf(sql));
        return readMysqlView(sql, db, ref.table, usageTables);
      }),
    overview: (db, schema) =>
      guardedSchema(config, ctx, async () => {
        if (schema !== null) throw new SchemaError("invalid_request", "MySQL has no schemas.");
        return readMysqlOverview(clients.get(db), db, engine);
      }),
    routinesSummary: (db, _schema, bodies) =>
      guardedSchema(config, ctx, () => readMysqlRoutinesSummary(clients.get(db), db, bodies)),
    routineIdentities: async () => [],
    runDefinition: (db, statements, atomic) =>
      runDefinitionStatements(config, ctx, clients.get(db), statements, atomic),
    userTypes: async () => new Set(),
    functionUsers: async () => 0,
    managedFunctionNames: async () => new Set(),
    closeDatabase: (db) => clients.closeDatabase(db),
    close: () => clients.close(),
  };
}
