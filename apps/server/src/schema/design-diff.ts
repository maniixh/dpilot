import {
  type CheckDesign,
  type ColumnDesign,
  type DefaultValue,
  type Dialect,
  type DraftCheck,
  type DraftColumn,
  type DraftForeignKey,
  type DraftIndex,
  type ForeignKeyDesign,
  type IndexDesign,
  type IndexPart,
  type PrimaryKeyDesign,
  SCHEMA_LIMITS,
  type TableDesign,
  type TableDraft,
  type TableOptions,
  type TableRef,
} from "@dpilot/shared";
import { parseType } from "./type-grammar.ts";
import { SchemaError } from "./types.ts";

/** Changes come out in apply order; see `diff`. */
export interface DiffContext {
  dialect: Dialect;
  userTypes: ReadonlySet<string>;
}

export type ColumnChangeKey = keyof ColumnDesign | "position";

export type Change =
  | { kind: "create_table"; draft: TableDraft }
  | { kind: "rename_table"; from: TableRef; to: TableRef }
  | { kind: "table_comment"; comment: string }
  | { kind: "table_options"; options: Partial<TableOptions> }
  | { kind: "add_column"; column: DraftColumn }
  | { kind: "drop_column"; column: ColumnDesign }
  | { kind: "rename_column"; from: string; to: string }
  | {
      kind: "alter_column";
      name: string;
      before: ColumnDesign;
      after: DraftColumn;
      changed: ColumnChangeKey[];
    }
  | { kind: "drop_primary_key"; primaryKey: PrimaryKeyDesign }
  | { kind: "add_primary_key"; primaryKey: PrimaryKeyDesign }
  | { kind: "add_index"; index: DraftIndex }
  | { kind: "drop_index"; index: IndexDesign }
  | { kind: "rename_index"; from: string; to: string }
  | { kind: "add_check"; check: DraftCheck }
  | { kind: "drop_check"; check: CheckDesign }
  | { kind: "add_fk"; foreignKey: DraftForeignKey }
  | { kind: "drop_fk"; foreignKey: ForeignKeyDesign };

const encoder = new TextEncoder();

function invalid(message: string): SchemaError {
  return new SchemaError("invalid_request", message);
}

type KeyFn = (name: string) => string;

function keyFor(dialect: Dialect): KeyFn {
  return dialect === "mysql" ? (name) => name.toLowerCase() : (name) => name;
}

export function identifierTooLong(dialect: Dialect, name: string): boolean {
  return dialect === "mysql" ? [...name].length > 64 : encoder.encode(name).length > 63;
}

function checkName(ctx: DiffContext, what: string, name: string): void {
  if (name.trim() === "") throw invalid(`A ${what} name is empty`);
  if (identifierTooLong(ctx.dialect, name)) {
    const limit = ctx.dialect === "mysql" ? "64 characters" : "63 bytes";
    throw invalid(`The ${what} name "${name}" is longer than ${limit}`);
  }
}

function checkExpression(what: string, text: string | null): void {
  if (text !== null && encoder.encode(text).length > SCHEMA_LIMITS.expressionBytes) {
    throw invalid(`The ${what} expression is too long`);
  }
}

function checkUnique(key: KeyFn, what: string, names: readonly string[]): void {
  const seen = new Set<string>();
  for (const name of names) {
    const k = key(name);
    if (seen.has(k)) throw invalid(`Duplicate ${what} name "${name}"`);
    seen.add(k);
  }
}

function checkLimit(what: string, count: number, max: number): void {
  if (count > max) throw invalid(`A table can have at most ${max} ${what}`);
}

function rawType(text: string): string {
  return text.trim().replace(/\s+/g, " ").toLowerCase();
}

function normalizeType(dialect: Dialect, text: string, userTypes: ReadonlySet<string>): string {
  const parsed = parseType(dialect, text, userTypes);
  return parsed.ok ? parsed.canonical : rawType(text);
}

/** `typeKept` marks columns whose type text equals the original's, so it needs no re-parsing. */
function validateDraft(
  draft: TableDraft,
  ctx: DiffContext,
  key: KeyFn,
  typeKept: (column: DraftColumn) => boolean,
): void {
  checkName(ctx, "table", draft.ref.table);
  checkLimit("columns", draft.columns.length, SCHEMA_LIMITS.columns);
  checkLimit("indexes", draft.indexes.length, SCHEMA_LIMITS.indexes);
  checkLimit("foreign keys", draft.foreignKeys.length, SCHEMA_LIMITS.foreignKeys);
  checkLimit("checks", draft.checks.length, SCHEMA_LIMITS.checks);

  for (const column of draft.columns) {
    checkName(ctx, "column", column.name);
    const parsed = typeKept(column) ? null : parseType(ctx.dialect, column.type, ctx.userTypes);
    if (parsed && !parsed.ok) throw invalid(`Column "${column.name}": ${parsed.message}`);
    if (column.default.kind === "expression") checkExpression("default", column.default.sql);
    checkExpression("generated", column.generated?.expression ?? null);
  }
  for (const index of draft.indexes) {
    checkName(ctx, "index", index.name);
    checkExpression("index predicate", index.predicate);
  }
  for (const check of draft.checks) {
    checkName(ctx, "check", check.name);
    checkExpression("check", check.expression);
  }
  for (const fk of draft.foreignKeys) {
    checkName(ctx, "foreign key", fk.name);
    checkName(ctx, "referenced table", fk.refTable);
  }
  if (draft.primaryKey?.name) checkName(ctx, "primary key", draft.primaryKey.name);

  checkUnique(
    key,
    "column",
    draft.columns.map((c) => c.name),
  );
  checkUnique(
    key,
    "index",
    draft.indexes.map((i) => i.name),
  );
  checkUnique(
    key,
    "check",
    draft.checks.map((c) => c.name),
  );
  checkUnique(
    key,
    "foreign key",
    draft.foreignKeys.map((f) => f.name),
  );

  const columns = new Set(draft.columns.map((c) => key(c.name)));
  const requireColumn = (where: string, name: string) => {
    if (!columns.has(key(name))) throw invalid(`${where} uses the missing column "${name}"`);
  };
  for (const name of draft.primaryKey?.columns ?? []) requireColumn("The primary key", name);
  for (const index of draft.indexes) {
    for (const part of index.parts) {
      if ("column" in part) requireColumn(`Index "${index.name}"`, part.column);
    }
  }
  for (const fk of draft.foreignKeys) {
    for (const name of fk.columns) requireColumn(`Foreign key "${fk.name}"`, name);
    if (fk.columns.length !== fk.refColumns.length) {
      throw invalid(`Foreign key "${fk.name}" needs as many referenced columns as columns`);
    }
  }
  for (const column of draft.columns) {
    if (column.after !== null && column.after !== "first") {
      requireColumn(`Column "${column.name}" position`, column.after);
    }
  }
}

function sameRef(a: TableRef, b: TableRef): boolean {
  return a.schema === b.schema && a.table === b.table;
}

interface Matched<D extends { originalName: string | null }, O> {
  pairs: { draft: D; original: O }[];
  added: D[];
  dropped: O[];
}

function matchByOriginalName<D extends { originalName: string | null }, O extends { name: string }>(
  what: string,
  key: KeyFn,
  originals: readonly O[],
  drafts: readonly D[],
): Matched<D, O> {
  const byName = new Map(originals.map((o) => [key(o.name), o]));
  const used = new Set<string>();
  const pairs: Matched<D, O>["pairs"] = [];
  const added: D[] = [];
  for (const draft of drafts) {
    if (draft.originalName === null) {
      added.push(draft);
      continue;
    }
    const k = key(draft.originalName);
    const original = byName.get(k);
    if (!original) throw invalid(`The ${what} "${draft.originalName}" does not exist`);
    if (used.has(k)) throw invalid(`The ${what} "${draft.originalName}" is used twice`);
    used.add(k);
    pairs.push({ draft, original });
  }
  const dropped = originals.filter((o) => !used.has(key(o.name)));
  return { pairs, added, dropped };
}

function sameDefault(a: DefaultValue, b: DefaultValue): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "literal" && b.kind === "literal") return a.text === b.text;
  if (a.kind === "expression" && b.kind === "expression") return a.sql.trim() === b.sql.trim();
  return true;
}

function sameGenerated(a: ColumnDesign["generated"], b: ColumnDesign["generated"]): boolean {
  if (a === null || b === null) return a === b;
  return a.kind === b.kind && a.expression.trim() === b.expression.trim();
}

function changedColumnKeys(
  before: ColumnDesign,
  after: DraftColumn,
  ctx: DiffContext,
): ColumnChangeKey[] {
  const changed: ColumnChangeKey[] = [];
  if (rawType(before.type) !== rawType(after.type)) {
    const normalize = (text: string) => normalizeType(ctx.dialect, text, ctx.userTypes);
    if (normalize(before.type) !== normalize(after.type)) changed.push("type");
  }
  if (before.nullable !== after.nullable) changed.push("nullable");
  if (!sameDefault(before.default, after.default)) changed.push("default");
  if (before.comment !== after.comment) changed.push("comment");
  if (before.collation !== after.collation) changed.push("collation");
  if (!sameGenerated(before.generated, after.generated)) changed.push("generated");
  if (before.autoIncrement !== after.autoIncrement) changed.push("autoIncrement");
  if (before.onUpdate !== after.onUpdate) changed.push("onUpdate");
  if (before.invisible !== after.invisible) changed.push("invisible");
  if (after.after !== null) changed.push("position");
  return changed;
}

function samePart(a: IndexPart, b: IndexPart, key: KeyFn): boolean {
  if ("expression" in a || "expression" in b) {
    return "expression" in a && "expression" in b && a.expression.trim() === b.expression.trim();
  }
  return key(a.column) === key(b.column) && a.direction === b.direction && a.length === b.length;
}

function sameList(a: readonly string[], b: readonly string[], key: KeyFn): boolean {
  return a.length === b.length && a.every((name, i) => key(name) === key(b[i] ?? ""));
}

function indexDefinitionChanged(
  before: IndexDesign,
  after: DraftIndex,
  renamed: (name: string) => string,
  key: KeyFn,
): boolean {
  const beforeParts = before.parts.map((p): IndexPart => {
    return "column" in p ? { ...p, column: renamed(p.column) } : p;
  });
  return (
    before.unique !== after.unique ||
    before.method !== after.method ||
    before.fulltextConfig !== after.fulltextConfig ||
    (before.predicate ?? "").trim() !== (after.predicate ?? "").trim() ||
    beforeParts.length !== after.parts.length ||
    beforeParts.some((part, i) => {
      const other = after.parts[i];
      return !other || !samePart(part, other, key);
    })
  );
}

function sameForeignKey(
  before: ForeignKeyDesign,
  after: DraftForeignKey,
  renamed: (name: string) => string,
  refersToSelf: boolean,
  key: KeyFn,
): boolean {
  const refColumns = refersToSelf ? before.refColumns.map(renamed) : before.refColumns;
  return (
    sameList(before.columns.map(renamed), after.columns, key) &&
    before.refSchema === after.refSchema &&
    before.refTable === after.refTable &&
    sameList(refColumns, after.refColumns, key) &&
    before.onDelete === after.onDelete &&
    before.onUpdate === after.onUpdate
  );
}

function diffTable(original: TableDesign, draft: TableDraft, ctx: DiffContext): Change[] {
  const key = keyFor(ctx.dialect);
  const changes: Change[] = [];

  if (draft.originalRef === null || !sameRef(draft.originalRef, original.ref)) {
    throw invalid("The draft does not match the original table");
  }
  if (draft.ref.schema !== original.ref.schema) {
    throw invalid("Moving a table to another schema is not supported");
  }

  const columns = matchByOriginalName("column", key, original.columns, draft.columns);
  const renames = new Map<string, string>();
  for (const { draft: after, original: before } of columns.pairs) {
    renames.set(key(before.name), after.name);
  }
  // A dropped column maps to a name no draft column can have, so anything using it looks changed.
  for (const dropped of columns.dropped) renames.set(key(dropped.name), `\0${dropped.name}`);
  const renamed = (name: string) => renames.get(key(name)) ?? name;

  const columnRenames: Extract<Change, { kind: "rename_column" }>[] = [];
  const columnAlters: Change[] = [];
  for (const { draft: after, original: before } of columns.pairs) {
    const rename = before.name !== after.name;
    const changed = changedColumnKeys(before, after, ctx);
    if (!before.editable && (rename || changed.length > 0)) {
      throw invalid(`Column "${before.name}" cannot be edited: ${before.reason ?? "unsupported"}`);
    }
    if (rename) columnRenames.push({ kind: "rename_column", from: before.name, to: after.name });
    if (changed.length > 0) {
      columnAlters.push({ kind: "alter_column", name: after.name, before, after, changed });
    }
  }

  const indexes = matchByOriginalName("index", key, original.indexes, draft.indexes);
  const indexDrops: Change[] = indexes.dropped.map((index) => ({ kind: "drop_index", index }));
  const indexRenames: Extract<Change, { kind: "rename_index" }>[] = [];
  const indexAdds: Change[] = indexes.added.map((index) => ({ kind: "add_index", index }));
  for (const { draft: after, original: before } of indexes.pairs) {
    const redefined = indexDefinitionChanged(before, after, renamed, key);
    const rename = before.name !== after.name;
    if (!before.editable && (redefined || rename)) {
      throw invalid(`Index "${before.name}" cannot be edited: ${before.reason ?? "unsupported"}`);
    }
    if (redefined) {
      indexDrops.push({ kind: "drop_index", index: before });
      indexAdds.push({ kind: "add_index", index: after });
    } else if (rename) {
      indexRenames.push({ kind: "rename_index", from: before.name, to: after.name });
    }
  }

  const checks = matchByOriginalName("check", key, original.checks, draft.checks);
  const checkDrops: Change[] = checks.dropped.map((check) => ({ kind: "drop_check", check }));
  const checkAdds: Change[] = checks.added.map((check) => ({ kind: "add_check", check }));
  for (const { draft: after, original: before } of checks.pairs) {
    const changed =
      before.name !== after.name ||
      before.expression.trim() !== after.expression.trim() ||
      columns.dropped.some((column) => mentionsName(before.expression, column.name, key));
    if (changed && !before.editable) {
      throw invalid(`Check "${before.name}" cannot be edited: ${before.reason ?? "unsupported"}`);
    }
    if (changed) {
      checkDrops.push({ kind: "drop_check", check: before });
      checkAdds.push({ kind: "add_check", check: after });
    }
  }

  const fks = matchByOriginalName("foreign key", key, original.foreignKeys, draft.foreignKeys);
  const fkDrops: Change[] = fks.dropped.map((foreignKey) => ({ kind: "drop_fk", foreignKey }));
  const fkAdds: Change[] = fks.added.map((foreignKey) => ({ kind: "add_fk", foreignKey }));
  for (const { draft: after, original: before } of fks.pairs) {
    const refersToSelf =
      key(before.refTable) === key(original.ref.table) &&
      (before.refSchema === null || before.refSchema === original.ref.schema);
    const changed =
      before.name !== after.name || !sameForeignKey(before, after, renamed, refersToSelf, key);
    if (changed && !before.editable) {
      throw invalid(
        `Foreign key "${before.name}" cannot be edited: ${before.reason ?? "unsupported"}`,
      );
    }
    if (changed) {
      fkDrops.push({ kind: "drop_fk", foreignKey: before });
      fkAdds.push({ kind: "add_fk", foreignKey: after });
    }
  }

  const pk = primaryKeyChanges(original.primaryKey, draft.primaryKey, renamed, key);
  changes.push(...fkDrops, ...checkDrops, ...indexDrops);
  if (pk.drop) changes.push(pk.drop);
  changes.push(...columns.dropped.map((column): Change => ({ kind: "drop_column", column })));
  changes.push(...orderRenames(columnRenames, key), ...columnAlters);
  changes.push(...columns.added.map((column): Change => ({ kind: "add_column", column })));
  if (pk.add) changes.push(pk.add);
  changes.push(...orderRenames(indexRenames, key), ...indexAdds);
  changes.push(...checkAdds, ...fkAdds);
  if (original.comment !== draft.comment) {
    changes.push({ kind: "table_comment", comment: draft.comment });
  }
  const options = changedOptions(original.options, draft.options);
  if (Object.keys(options).length > 0) changes.push({ kind: "table_options", options });
  if (draft.ref.table !== original.ref.table) {
    changes.push({ kind: "rename_table", from: original.ref, to: draft.ref });
  }
  return changes;
}

function primaryKeyChanges(
  before: PrimaryKeyDesign | null,
  after: PrimaryKeyDesign | null,
  renamed: (name: string) => string,
  key: KeyFn,
): { drop: Change | null; add: Change | null } {
  if (before === null) {
    return { drop: null, add: after && { kind: "add_primary_key", primaryKey: after } };
  }
  const drop: Change = { kind: "drop_primary_key", primaryKey: before };
  if (after === null) return { drop, add: null };
  const same =
    sameList(before.columns.map(renamed), after.columns, key) &&
    (after.name === null || after.name === before.name);
  return same
    ? { drop: null, add: null }
    : { drop, add: { kind: "add_primary_key", primaryKey: after } };
}

/** Orders renames so each target name is free; a cycle (a swap) can't be done in one apply. */
function orderRenames<T extends { from: string; to: string }>(
  renames: readonly T[],
  key: KeyFn,
): T[] {
  const pending = [...renames];
  const ordered: T[] = [];
  while (pending.length > 0) {
    const index = pending.findIndex((rename) =>
      pending.every((other) => other === rename || key(other.from) !== key(rename.to)),
    );
    const next = pending[index];
    if (!next) {
      throw invalid("Swapping names isn't supported in one apply; rename in two steps.");
    }
    pending.splice(index, 1);
    ordered.push(next);
  }
  return ordered;
}

function mentionsName(expression: string, name: string, key: KeyFn): boolean {
  const tokens = expression.match(/[\p{L}\p{N}_$]+/gu) ?? [];
  return tokens.some((token) => key(token) === key(name));
}

function changedOptions(before: TableOptions, after: TableOptions): Partial<TableOptions> {
  const changed: Partial<TableOptions> = {};
  if (before.engine !== after.engine) changed.engine = after.engine;
  if (before.collation !== after.collation) changed.collation = after.collation;
  // The counter moves with every insert, so only an explicit new value counts; null leaves it alone.
  if (after.autoIncrement !== null && before.autoIncrement !== after.autoIncrement) {
    changed.autoIncrement = after.autoIncrement;
  }
  return changed;
}

/**
 * Changes come out in apply order:
 * 1. drop_fk, drop_check, drop_index, drop_primary_key
 * 2. drop_column
 * 3. rename_column (each target name free), then alter_column (under its new name)
 * 4. add_column, then add_primary_key
 * 5. rename_index (each target name free), add_index, add_check, add_fk
 * 6. table_comment, table_options
 * 7. rename_table
 * A create has the single `create_table`.
 */
export function diff(original: TableDesign | null, draft: TableDraft, ctx: DiffContext): Change[] {
  const key = keyFor(ctx.dialect);
  const originalColumns = new Map((original?.columns ?? []).map((c) => [key(c.name), c]));
  validateDraft(draft, ctx, key, (column) => {
    const before =
      column.originalName === null ? undefined : originalColumns.get(key(column.originalName));
    return before !== undefined && rawType(before.type) === rawType(column.type);
  });
  if (original === null) {
    if (draft.originalRef !== null) throw invalid("A new table cannot have an original table");
    const named = [
      ...draft.columns,
      ...draft.indexes,
      ...draft.checks,
      ...draft.foreignKeys,
    ].filter((item) => item.originalName !== null);
    if (named.length > 0) throw invalid("A new table cannot refer to original items");
    return [{ kind: "create_table", draft }];
  }
  return diffTable(original, draft, ctx);
}
