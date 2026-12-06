import type {
  CheckDesign,
  ColumnDesign,
  DefaultValue,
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
import { numberish, parseRows, textish } from "../engines/rows.ts";
import type { AdapterContext, SqlClientFactory } from "../engines/types.ts";
import {
  clientCache,
  guardedSchema,
  runDefinitionStatements,
  runStatements,
} from "./catalog.ts";
import { schemaFeatures } from "./features.ts";
import type { LiteralMode } from "./literals.ts";
import { createTableScript } from "./postgres-ddl.ts";
import { readPostgresOverview, readPostgresRoutinesSummary } from "./postgres-overview.ts";
import {
  definitionChecks,
  postgresRoutineIdentities,
  readPostgresRoutine,
  readPostgresView,
} from "./postgres-routines.ts";
import { MANAGED_FUNCTION_COMMENT } from "./triggers.ts";
import { parseType, TYPE_NAMES } from "./type-grammar.ts";
import { type SchemaAdapter, SchemaError } from "./types.ts";
import { designVersion, triggerVersion } from "./version.ts";

const DEFAULT_SCHEMA = "public";

const RELATION_SQL = `SELECT c.relkind::text AS kind, obj_description(c.oid, 'pg_class') AS comment
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('r', 'p', 'v', 'm', 'f')`;
/** Shared with the overview, which reads every relation of a schema at once. */
export const COLUMNS_SELECT = `SELECT c.relname::text AS relation, a.attname::text AS name,
  format_type(a.atttypid, a.atttypmod) AS type,
  NOT a.attnotnull AS nullable, pg_get_expr(d.adbin, d.adrelid) AS "defaultSql",
  a.attgenerated::text AS generated, a.attidentity::text AS identity,
  col_description(a.attrelid, a.attnum) AS comment,
  CASE WHEN a.attcollation <> t.typcollation THEN co.collname::text END AS collation,
  CASE WHEN a.attcollation <> t.typcollation THEN cn.nspname::text END AS "collationSchema",
  (bt.typcategory = 'A') AS "domainOfArray",
  current_setting('standard_conforming_strings') = 'on' AS "standardStrings"
  FROM pg_attribute a
  JOIN pg_class c ON c.oid = a.attrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_type t ON t.oid = a.atttypid
  LEFT JOIN pg_type bt ON bt.oid = t.typbasetype AND t.typtype = 'd'
  LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
  LEFT JOIN pg_collation co ON co.oid = a.attcollation
  LEFT JOIN pg_namespace cn ON cn.oid = co.collnamespace`;
const COLUMNS_SQL = `${COLUMNS_SELECT}
  WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped
  ORDER BY a.attnum`;
const CONSTRAINTS_SQL = `SELECT con.conname::text AS name, con.contype::text AS type,
  pg_get_expr(con.conbin, con.conrelid) AS expression, k.ord::int AS ord, a.attname::text AS "column",
  (con.connoinherit OR NOT con.convalidated) AS "checkOddities"
  FROM pg_constraint con
  JOIN pg_class c ON c.oid = con.conrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  LEFT JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord) ON true
  LEFT JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
  WHERE n.nspname = $1 AND c.relname = $2 AND con.contype IN ('p', 'c')
  ORDER BY con.conname, k.ord`;
export const FOREIGN_KEY_SELECT = `SELECT con.conname::text AS name, fn.nspname::text AS "fromSchema",
  fc.relname::text AS "fromTable", rn.nspname::text AS "refSchema", rc.relname::text AS "refTable",
  fa.attname::text AS "column", ra.attname::text AS "refColumn", k.ord::int AS ord,
  con.confupdtype::text AS "onUpdate", con.confdeltype::text AS "onDelete",
  (con.condeferrable OR con.condeferred OR con.confmatchtype <> 's' OR NOT con.convalidated
    OR (to_jsonb(con) ->> 'confdelsetcols') IS NOT NULL) AS "fkOddities"
  FROM pg_constraint con
  JOIN pg_class fc ON fc.oid = con.conrelid
  JOIN pg_namespace fn ON fn.oid = fc.relnamespace
  JOIN pg_class rc ON rc.oid = con.confrelid
  JOIN pg_namespace rn ON rn.oid = rc.relnamespace
  CROSS JOIN LATERAL unnest(con.conkey, con.confkey) WITH ORDINALITY AS k(attnum, fattnum, ord)
  JOIN pg_attribute fa ON fa.attrelid = con.conrelid AND fa.attnum = k.attnum
  JOIN pg_attribute ra ON ra.attrelid = con.confrelid AND ra.attnum = k.fattnum
  WHERE con.contype = 'f'`;
const OUTGOING_SQL = `${FOREIGN_KEY_SELECT} AND fn.nspname = $1 AND fc.relname = $2
  ORDER BY con.conname, k.ord`;
const INCOMING_SQL = `${FOREIGN_KEY_SELECT} AND rn.nspname = $1 AND rc.relname = $2
  ORDER BY fn.nspname, fc.relname, con.conname, k.ord`;
export const INDEXES_SELECT = `SELECT c.relname::text AS relation, ic.relname::text AS name,
  i.indisunique AS "unique", am.amname::text AS method,
  pg_get_expr(i.indpred, i.indrelid) AS predicate, i.indnkeyatts::int AS "keyCount",
  i.indnatts::int AS "totalCount", k.ord::int AS ord, a.attname::text AS "column",
  pg_get_indexdef(i.indexrelid, k.ord::int, true) AS definition,
  pg_index_column_has_property(i.indexrelid, k.ord::int, 'desc') AS descending,
  pg_index_column_has_property(i.indexrelid, k.ord::int, 'nulls_first') AS "nullsFirst",
  oc.opcdefault AS "defaultOpclass",
  (i.indcollation[k.ord - 1] <> COALESCE(a.attcollation, i.indcollation[k.ord - 1])) AS "customCollation",
  (ic.reloptions IS NOT NULL) AS "hasOptions",
  (to_jsonb(i) ->> 'indnullsnotdistinct') = 'true' AS "nullsNotDistinct",
  con.contype::text AS "constraintType"
  FROM pg_index i
  JOIN pg_class ic ON ic.oid = i.indexrelid
  JOIN pg_class c ON c.oid = i.indrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_am am ON am.oid = ic.relam
  CROSS JOIN LATERAL generate_series(1, i.indnkeyatts::int) AS k(ord)
  LEFT JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[k.ord - 1]
  LEFT JOIN pg_opclass oc ON oc.oid = i.indclass[k.ord - 1]
  LEFT JOIN pg_constraint con ON con.conindid = i.indexrelid AND con.contype IN ('u', 'x')`;
const INDEXES_SQL = `${INDEXES_SELECT}
  WHERE n.nspname = $1 AND c.relname = $2 AND NOT i.indisprimary
  ORDER BY ic.relname, k.ord`;
const USER_TYPES_SQL = `SELECT t.typname::text AS name
  FROM pg_type t
  JOIN pg_namespace n ON n.oid = t.typnamespace
  LEFT JOIN pg_class c ON c.oid = t.typrelid
  WHERE n.nspname = $1 AND (t.typtype IN ('e', 'd', 'r', 'm') OR (t.typtype = 'c' AND c.relkind = 'c'))`;
const TRIGGERS_SQL = `SELECT t.tgname::text AS name, t.tgtype::int AS type,
  pg_get_expr(t.tgqual, t.tgrelid) AS "when", p.proname::text AS "functionName",
  pn.nspname::text AS "functionSchema", p.prosrc AS source, l.lanname::text AS language,
  obj_description(p.oid, 'pg_proc') AS "functionComment",
  (t.tgnargs > 0 OR t.tgattr::text <> '' OR t.tgdeferrable OR t.tgconstraint <> 0
    OR (to_jsonb(t) ->> 'tgnewtable') IS NOT NULL
    OR (to_jsonb(t) ->> 'tgoldtable') IS NOT NULL) AS odd
  FROM pg_trigger t
  JOIN pg_class c ON c.oid = t.tgrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_proc p ON p.oid = t.tgfoid
  JOIN pg_namespace pn ON pn.oid = p.pronamespace
  JOIN pg_language l ON l.oid = p.prolang
  WHERE n.nspname = $1 AND c.relname = $2 AND NOT t.tgisinternal
  AND COALESCE((to_jsonb(t) ->> 'tgparentid')::bigint, 0) = 0
  ORDER BY t.tgname`;
const FUNCTION_USERS_SQL = `SELECT count(*)::int AS total
  FROM pg_trigger t
  JOIN pg_proc p ON p.oid = t.tgfoid
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE NOT t.tgisinternal AND COALESCE((to_jsonb(t) ->> 'tgparentid')::bigint, 0) = 0 AND n.nspname = $1 AND p.proname = $2`;
const MANAGED_NAMES_SQL = `SELECT p.proname::text AS name
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = $1 AND p.proname LIKE 'dpilot\\_trg\\_%'`;
const ENCODINGS_SQL =
  "SELECT DISTINCT pg_encoding_to_char(conforencoding)::text AS name FROM pg_conversion ORDER BY 1";
const COLLATIONS_SQL = "SELECT DISTINCT collname::text AS name FROM pg_collation ORDER BY 1";
const TS_CONFIGS_SQL =
  "SELECT cfgname::text AS name FROM pg_ts_config WHERE pg_ts_config_is_visible(oid) ORDER BY 1";

const relationRow = z.object({ kind: textish, comment: textish.nullable() });
export const columnRow = z.object({
  name: textish,
  type: textish,
  nullable: z.boolean(),
  defaultSql: textish.nullable(),
  generated: textish,
  identity: textish,
  comment: textish.nullable(),
  collation: textish.nullable(),
  collationSchema: textish.nullable(),
  domainOfArray: z.boolean().nullable(),
  standardStrings: z.boolean(),
});
const constraintRow = z.object({
  name: textish,
  type: textish,
  expression: textish.nullable(),
  ord: numberish.nullable(),
  column: textish.nullable(),
  checkOddities: z.boolean(),
});
export const foreignKeyRow = z.object({
  name: textish,
  fromSchema: textish,
  fromTable: textish,
  refSchema: textish,
  refTable: textish,
  column: textish,
  refColumn: textish,
  ord: numberish,
  onUpdate: textish,
  onDelete: textish,
  fkOddities: z.boolean(),
});
export const indexRow = z.object({
  name: textish,
  unique: z.boolean(),
  method: textish,
  predicate: textish.nullable(),
  keyCount: numberish,
  totalCount: numberish,
  ord: numberish,
  column: textish.nullable(),
  definition: textish,
  descending: z.boolean().nullable(),
  nullsFirst: z.boolean().nullable(),
  defaultOpclass: z.boolean().nullable(),
  customCollation: z.boolean().nullable(),
  hasOptions: z.boolean(),
  nullsNotDistinct: z.boolean().nullable(),
  constraintType: textish.nullable(),
});
const nameRow = z.object({ name: textish });
const triggerRow = z.object({
  name: textish,
  type: numberish,
  when: textish.nullable(),
  functionName: textish,
  functionSchema: textish,
  source: textish,
  language: textish,
  functionComment: textish.nullable(),
  odd: z.boolean(),
});

export type PostgresColumnRow = z.output<typeof columnRow>;
export type PostgresConstraintRow = z.output<typeof constraintRow>;
export type PostgresForeignKeyRow = z.output<typeof foreignKeyRow>;
export type PostgresIndexRow = z.output<typeof indexRow>;

const NUMBER = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const CAST_CHAIN = /^(?:::[A-Za-z_"][\w ."[\]()$,]*)+$/;

function readQuoted(text: string): { value: string; rest: string; escaped: boolean } | null {
  const escaped = text.startsWith("E'") || text.startsWith("e'");
  const start = escaped ? 1 : 0;
  if (text.charAt(start) !== "'") return null;
  let value = "";
  for (let i = start + 1; i < text.length; i++) {
    const char = text.charAt(i);
    if (char !== "'") {
      value += char;
    } else if (text.charAt(i + 1) === "'") {
      value += "'";
      i++;
    } else {
      return { value, rest: text.slice(i + 1), escaped };
    }
  }
  return null;
}

/** A literal is a quoted constant with an optional cast, or a bare number or boolean. */
export function postgresDefault(sql: string, standardStrings: boolean): DefaultValue {
  const text = sql.trim();
  if (/^NULL(?:::[\w ."[\]()$,]+)?$/i.test(text)) return { kind: "null" };
  const quoted = readQuoted(text);
  if (quoted && (quoted.rest === "" || CAST_CHAIN.test(quoted.rest))) {
    const unescaped =
      quoted.escaped || !standardStrings ? quoted.value.replaceAll("\\\\", "\\") : quoted.value;
    return { kind: "literal", text: unescaped };
  }
  if (NUMBER.test(text) || /^(?:true|false)$/i.test(text)) return { kind: "literal", text };
  return { kind: "expression", sql: text };
}

function columnReason(row: PostgresColumnRow, userTypes: ReadonlySet<string>): string | null {
  if (row.domainOfArray === true) return "Domains over arrays can't be edited here.";
  if (row.collationSchema !== null && row.collationSchema !== "pg_catalog") {
    return `The collation ${row.collationSchema}.${row.collation} can't be edited here.`;
  }
  if (!parseType("postgres", row.type, userTypes).ok) {
    return `The type ${row.type} isn't supported by the designer.`;
  }
  return null;
}

export function postgresColumn(
  row: PostgresColumnRow,
  userTypes: ReadonlySet<string> = new Set(),
): ColumnDesign {
  const expression = row.defaultSql;
  const generatedKind: "stored" | "virtual" | null =
    row.generated === "s" ? "stored" : row.generated === "v" ? "virtual" : null;
  const generated =
    generatedKind !== null && expression !== null ? { kind: generatedKind, expression } : null;
  const identity = row.identity === "a" ? "identity_always" : "identity_by_default";
  const isSequence = expression?.startsWith("nextval(") === true;
  const autoIncrement: ColumnDesign["autoIncrement"] =
    row.identity !== "" ? identity : isSequence ? "sequence" : "none";
  const def: DefaultValue =
    expression === null || generated !== null
      ? { kind: "none" }
      : isSequence
        ? { kind: "expression", sql: expression }
        : postgresDefault(expression, row.standardStrings);
  const reason = columnReason(row, userTypes);
  return {
    name: row.name,
    type: row.type,
    nullable: row.nullable,
    default: def,
    comment: row.comment ?? "",
    collation: row.collation,
    generated,
    autoIncrement,
    onUpdate: null,
    invisible: false,
    editable: reason === null,
    reason,
  };
}

function groupBy<T>(rows: readonly T[], id: (row: T) => string): T[][] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = id(row);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.values()];
}

export function postgresConstraints(
  rows: readonly PostgresConstraintRow[],
  table: string,
): { primaryKey: PrimaryKeyDesign | null; checks: CheckDesign[] } {
  let primaryKey: PrimaryKeyDesign | null = null;
  const checks: CheckDesign[] = [];
  for (const group of groupBy(rows, (row) => row.name)) {
    const [first] = group;
    if (!first) continue;
    if (first.type === "p") {
      const columns = [...group]
        .sort((a, b) => (a.ord ?? 0) - (b.ord ?? 0))
        .map((row) => row.column ?? "");
      // The default name is left out, so a designed key reads back the way it was built.
      primaryKey = { name: first.name === `${table}_pkey` ? null : first.name, columns };
    } else {
      const odd = group.some((row) => row.checkOddities);
      checks.push({
        name: first.name,
        expression: first.expression ?? "",
        editable: !odd,
        reason: odd ? "Has NO INHERIT or NOT VALID; edit it in the SQL editor" : null,
      });
    }
  }
  return { primaryKey, checks };
}

const FK_ACTIONS: Record<string, FkAction> = {
  a: "no_action",
  r: "restrict",
  c: "cascade",
  n: "set_null",
  d: "set_default",
};

function foreignKeyGroups(rows: readonly PostgresForeignKeyRow[]): PostgresForeignKeyRow[][] {
  return groupBy(rows, (row) => `${row.fromSchema}\0${row.fromTable}\0${row.name}`).map((group) =>
    [...group].sort((a, b) => a.ord - b.ord),
  );
}

export function postgresForeignKeys(rows: readonly PostgresForeignKeyRow[]): ForeignKeyDesign[] {
  return foreignKeyGroups(rows).flatMap((group): ForeignKeyDesign[] => {
    const [first] = group;
    if (!first) return [];
    return [
      {
        name: first.name,
        columns: group.map((row) => row.column),
        refSchema: first.refSchema,
        refTable: first.refTable,
        refColumns: group.map((row) => row.refColumn),
        onDelete: FK_ACTIONS[first.onDelete] ?? "no_action",
        onUpdate: FK_ACTIONS[first.onUpdate] ?? "no_action",
        editable: !first.fkOddities,
        reason: first.fkOddities
          ? "Has DEFERRABLE, MATCH, NOT VALID or SET NULL column options; edit it in the SQL editor"
          : null,
      },
    ];
  });
}

export function postgresIncomingForeignKeys(
  rows: readonly PostgresForeignKeyRow[],
): IncomingForeignKey[] {
  return foreignKeyGroups(rows).flatMap((group): IncomingForeignKey[] => {
    const [first] = group;
    if (!first) return [];
    return [
      {
        name: first.name,
        fromSchema: first.fromSchema,
        fromTable: first.fromTable,
        columns: group.map((row) => row.column),
        refColumns: group.map((row) => row.refColumn),
      },
    ];
  });
}

const PLAIN_METHODS: Record<string, IndexDesign["method"]> = {
  btree: "btree",
  hash: "hash",
  gin: "gin",
  gist: "gist",
  brin: "brin",
};
const IDENTIFIER = /^(?:[A-Za-z_][\w$]*|"(?:[^"]|"")+")$/;

function unquoteIdentifier(text: string): string {
  return text.startsWith('"') ? text.slice(1, -1).replaceAll('""', '"') : text;
}

function stripParens(text: string): string {
  let result = text.trim();
  while (result.startsWith("(") && result.endsWith(")") && balanced(result.slice(1, -1))) {
    result = result.slice(1, -1).trim();
  }
  return result;
}

function balanced(text: string): boolean {
  let depth = 0;
  let quote: string | null = null;
  for (const char of text) {
    if (quote !== null) {
      if (char === quote) quote = null;
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === "(") {
      depth++;
    } else if (char === ")" && --depth < 0) {
      return false;
    }
  }
  return depth === 0 && quote === null;
}

function plainColumn(text: string): string | null {
  const inner = stripParens(text).replace(/::text$/, "");
  const bare = stripParens(inner);
  return IDENTIFIER.test(bare) ? unquoteIdentifier(bare) : null;
}

/**
 * Recognises what Dpilot's builder writes for a full-text index:
 * `to_tsvector('cfg'::regconfig, col)` or a `coalesce(col, ''::text) || ' '::text || ...` chain.
 */
export function parseFulltext(definition: string): { config: string; columns: string[] } | null {
  const match = /^to_tsvector\('((?:[^']|'')*)'::regconfig,\s*([\s\S]+)\)$/.exec(
    stripParens(definition),
  );
  const config = match?.[1];
  const body = match?.[2];
  if (config === undefined || body === undefined) return null;
  const pieces = body.split(" || ' '::text || ");
  const columns: string[] = [];
  for (const piece of pieces) {
    const coalesced = pieces.length > 1 ? /^coalesce\(([\s\S]+),\s*''::text\)$/.exec(piece) : null;
    const column = plainColumn(coalesced?.[1] ?? piece);
    if (column === null || (pieces.length > 1 && coalesced === null)) return null;
    columns.push(column);
  }
  return { config: config.replaceAll("''", "'"), columns };
}

function indexReasons(group: readonly PostgresIndexRow[]): string[] {
  const [first] = group;
  if (!first) return [];
  const reasons: string[] = [];
  if (PLAIN_METHODS[first.method] === undefined) reasons.push(`${first.method} indexes`);
  if (first.predicate !== null) reasons.push("Partial indexes");
  if (first.totalCount > first.keyCount) reasons.push("Indexes with INCLUDE columns");
  if (first.constraintType !== null) reasons.push("Indexes that back a constraint");
  if (first.nullsNotDistinct === true) reasons.push("NULLS NOT DISTINCT indexes");
  if (group.some((row) => row.defaultOpclass === false)) reasons.push("Custom operator classes");
  const oddNulls = group.some(
    (row) => row.nullsFirst !== null && row.nullsFirst !== (row.descending === true),
  );
  if (oddNulls) reasons.push("Custom NULLS ordering");
  if (group.some((row) => row.customCollation === true)) reasons.push("Custom collations");
  if (first.hasOptions) reasons.push("Indexes with storage parameters");
  if (group.some((row) => row.column === null && row.descending === true)) {
    reasons.push("Descending expression parts");
  }
  return reasons;
}

export function postgresIndexes(rows: readonly PostgresIndexRow[]): IndexDesign[] {
  return groupBy(rows, (row) => row.name).flatMap((group): IndexDesign[] => {
    const ordered = [...group].sort((a, b) => a.ord - b.ord);
    const [first] = ordered;
    if (!first) return [];
    const reasons = indexReasons(ordered);
    const parts: IndexPart[] = ordered.map((row) =>
      row.column === null
        ? { expression: stripParens(row.definition) }
        : { column: row.column, direction: row.descending ? "desc" : "asc", length: null },
    );
    const only = ordered.length === 1 ? parseFulltext(first.definition) : null;
    const fulltext = first.method === "gin" && first.predicate === null ? only : null;
    const method = PLAIN_METHODS[first.method] ?? "btree";
    return [
      {
        name: first.name,
        unique: first.unique,
        method: fulltext ? "fulltext" : method,
        parts: fulltext
          ? fulltext.columns.map((column) => ({ column, direction: "asc", length: null }))
          : parts,
        predicate: first.predicate,
        fulltextConfig: fulltext?.config ?? null,
        editable: reasons.length === 0,
        reason: reasons.length === 0 ? null : `${reasons.join(", ")} can't be edited here.`,
      },
    ];
  });
}

const TG_ROW = 1;
const TG_BEFORE = 2;
const TG_EVENTS = [
  [4, "insert"],
  [16, "update"],
  [8, "delete"],
  [32, "truncate"],
] as const;
const TG_INSTEAD = 64;
const ODD_REASON =
  "Has arguments, a column list, deferral or transition tables; edit it in the SQL editor.";

export async function postgresTriggers(
  rows: readonly z.output<typeof triggerRow>[],
  schema: string,
): Promise<TriggerDesign[]> {
  return Promise.all(
    rows.map(async (row) => {
      const sameSchema = row.functionSchema === schema;
      const functionName = sameSchema
        ? row.functionName
        : `${row.functionSchema}.${row.functionName}`;
      const managed =
        sameSchema &&
        row.language === "plpgsql" &&
        row.functionComment === MANAGED_FUNCTION_COMMENT;
      const reason = !managed
        ? `Uses the function ${functionName}, which Dpilot didn't create; edit it in the SQL editor.`
        : row.odd
          ? ODD_REASON
          : null;
      const body = {
        name: row.name,
        timing:
          (row.type & TG_INSTEAD) !== 0
            ? ("instead_of" as const)
            : (row.type & TG_BEFORE) !== 0
              ? ("before" as const)
              : ("after" as const),
        events: TG_EVENTS.filter(([bit]) => (row.type & bit) !== 0).map(([, event]) => event),
        level: (row.type & TG_ROW) !== 0 ? ("row" as const) : ("statement" as const),
        when: row.when,
        body: row.source,
        functionName,
        managed,
        editable: reason === null,
        reason,
      };
      return { ...body, version: await triggerVersion(body) };
    }),
  );
}

export function createPostgresSchemaAdapter(
  config: ConnectionConfig,
  factory: SqlClientFactory,
  ctx: AdapterContext,
): SchemaAdapter {
  const clients = clientCache(config, factory);
  const schemaOf = (ref: TableRef) => ref.schema ?? DEFAULT_SCHEMA;

  async function userTypes(db: string, schema: string | null): Promise<Set<string>> {
    const rows = parseRows(
      nameRow,
      await clients.get(db).query(USER_TYPES_SQL, [schema ?? DEFAULT_SCHEMA]),
    );
    return new Set(rows.map((row) => row.name));
  }

  async function read(db: string, ref: TableRef): Promise<TableDesign> {
    const sql = clients.get(db);
    const schema = schemaOf(ref);
    const params = [schema, ref.table];
    const [relation] = parseRows(relationRow, await sql.query(RELATION_SQL, params));
    if (!relation)
      throw new SchemaError("not_found", `Table ${schema}.${ref.table} doesn't exist.`);
    if (relation.kind !== "r") {
      throw new SchemaError("unsupported", `${ref.table} isn't an ordinary table.`);
    }
    const types = await userTypes(db, schema);
    const columns = parseRows(columnRow, await sql.query(COLUMNS_SQL, params));
    const constraints = parseRows(constraintRow, await sql.query(CONSTRAINTS_SQL, params));
    const indexes = parseRows(indexRow, await sql.query(INDEXES_SQL, params));
    const outgoing = parseRows(foreignKeyRow, await sql.query(OUTGOING_SQL, params));
    const incoming = parseRows(foreignKeyRow, await sql.query(INCOMING_SQL, params));
    const { primaryKey, checks } = postgresConstraints(constraints, ref.table);
    const body = {
      ref: { schema, table: ref.table },
      comment: relation.comment ?? "",
      options: { engine: null, collation: null, autoIncrement: null },
      columns: columns.map((row) => postgresColumn(row, types)),
      primaryKey,
      indexes: postgresIndexes(indexes),
      checks,
      foreignKeys: postgresForeignKeys(outgoing),
      incomingForeignKeys: postgresIncomingForeignKeys(incoming),
    };
    const triggers = parseRows(triggerRow, await sql.query(TRIGGERS_SQL, params));
    return {
      ...body,
      triggers: await postgresTriggers(triggers, schema),
      version: await designVersion(body),
    };
  }

  const literalMode = async (db: string): Promise<LiteralMode> => {
    const [row] = await clients
      .get(db)
      .query("SELECT current_setting('standard_conforming_strings') AS value");
    return { dialect: "postgres", standardStrings: String(row?.value ?? "on") === "on" };
  };

  return {
    design: (db, ref) => guardedSchema(config, ctx, () => read(db, ref)),
    ddl: (db, ref) =>
      guardedSchema(config, ctx, async () =>
        createTableScript(
          await read(db, ref),
          await literalMode(db),
          await userTypes(db, schemaOf(ref)),
        ),
      ),
    options: (db) =>
      guardedSchema(config, ctx, async (): Promise<SchemaOptions> => {
        const sql = clients.get(db);
        const encodings = parseRows(nameRow, await sql.query(ENCODINGS_SQL));
        const collations = parseRows(nameRow, await sql.query(COLLATIONS_SQL));
        const configs = parseRows(nameRow, await sql.query(TS_CONFIGS_SQL));
        const [row] = await sql.query("SELECT current_setting('server_version') AS version");
        return {
          engines: [],
          charsets: encodings.map((encoding) => ({ name: encoding.name, defaultCollation: "" })),
          collations: collations.map((collation) => ({ name: collation.name, charset: null })),
          types: [...TYPE_NAMES.postgres],
          fulltextConfigs: configs.map((entry) => entry.name),
          features: schemaFeatures("postgres", String(row?.version ?? "")),
        };
      }),
    literalMode: (db) => guardedSchema(config, ctx, () => literalMode(db)),
    run: (db, statements, atomic) =>
      runStatements(config, ctx, clients.get(db), statements, atomic),
    routine: (db, ref) =>
      guardedSchema(config, ctx, () =>
        readPostgresRoutine(clients.get(db), ref.schema ?? DEFAULT_SCHEMA, ref),
      ),
    view: (db, ref) =>
      guardedSchema(config, ctx, () =>
        readPostgresView(clients.get(db), schemaOf(ref), ref.table),
      ),
    routineIdentities: (db, schema, kind, name) =>
      guardedSchema(config, ctx, () =>
        postgresRoutineIdentities(clients.get(db), schema, kind, name),
      ),
    // PostgreSQL DDL is transactional, so a definition always runs in one transaction.
    runDefinition: (db, statements, _atomic, guard) =>
      runDefinitionStatements(
        config,
        ctx,
        clients.get(db),
        statements,
        true,
        definitionChecks(guard),
      ),
    overview: (db, schema) =>
      guardedSchema(config, ctx, () =>
        readPostgresOverview(clients.get(db), db, schema ?? DEFAULT_SCHEMA),
      ),
    routinesSummary: (db, schema, bodies) =>
      guardedSchema(config, ctx, () =>
        readPostgresRoutinesSummary(clients.get(db), schema ?? DEFAULT_SCHEMA, bodies),
      ),
    userTypes: (db, schema) => guardedSchema(config, ctx, () => userTypes(db, schema)),
    managedFunctionNames: (db, ref) =>
      guardedSchema(config, ctx, async () => {
        const rows = parseRows(
          nameRow,
          await clients.get(db).query(MANAGED_NAMES_SQL, [schemaOf(ref)]),
        );
        return new Set(rows.map((row) => row.name));
      }),
    functionUsers: (db, ref, name) =>
      guardedSchema(config, ctx, async () => {
        const [row] = await clients.get(db).query(FUNCTION_USERS_SQL, [schemaOf(ref), name]);
        return Number(row?.total ?? 0);
      }),
    closeDatabase: (db) => clients.closeDatabase(db),
    close: () => clients.close(),
  };
}
