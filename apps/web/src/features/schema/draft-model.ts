import type {
  CheckDesign,
  ColumnDesign,
  DefaultValue,
  Dialect,
  DraftCheck,
  DraftColumn,
  DraftForeignKey,
  DraftIndex,
  ForeignKeyDesign,
  IndexDesign,
  SchemaFeatures,
  TableDesign,
  TableDraft,
} from "@dpilot/shared";
import { fkColumnsMatch, indexProblems } from "./key-model.ts";

/** The design's `editable` and `reason` describe the server's rules, not part of the draft. */
function withoutFlags<T extends { editable: boolean; reason: string | null }>(
  item: T,
): Omit<T, "editable" | "reason"> {
  const { editable: _editable, reason: _reason, ...rest } = item;
  return rest;
}

const columnOf = (column: ColumnDesign): DraftColumn => ({
  ...withoutFlags(column),
  originalName: column.name,
  using: null,
  after: null,
});
const indexOf = (index: IndexDesign): DraftIndex => ({
  ...withoutFlags(index),
  originalName: index.name,
});
const checkOf = (check: CheckDesign): DraftCheck => ({
  ...withoutFlags(check),
  originalName: check.name,
});
const foreignKeyOf = (fk: ForeignKeyDesign): DraftForeignKey => ({
  ...withoutFlags(fk),
  originalName: fk.name,
});

export function draftFromDesign(design: TableDesign): TableDraft {
  return {
    ref: design.ref,
    originalRef: design.ref,
    comment: design.comment,
    // The live counter is not a setting; null leaves it alone unless the user types a value.
    options: { ...design.options, autoIncrement: null },
    columns: design.columns.map(columnOf),
    primaryKey: design.primaryKey,
    indexes: design.indexes.map(indexOf),
    checks: design.checks.map(checkOf),
    foreignKeys: design.foreignKeys.map(foreignKeyOf),
  };
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Compares items by their original name; each added, removed or edited item counts once. */
function countList<D extends { originalName: string | null }, O extends { name: string }>(
  originals: readonly O[],
  drafts: readonly D[],
  toDraft: (original: O) => D,
  isEdited: (draft: D, original: D) => boolean,
): number {
  const byName = new Map(originals.map((item) => [item.name, toDraft(item)]));
  let count = 0;
  const kept = new Set<string>();
  for (const draft of drafts) {
    const original = draft.originalName === null ? undefined : byName.get(draft.originalName);
    if (original === undefined) count += 1;
    else {
      kept.add(draft.originalName ?? "");
      if (isEdited(draft, original)) count += 1;
    }
  }
  return count + originals.filter((item) => !kept.has(item.name)).length;
}

export function changeCount(design: TableDesign, draft: TableDraft): number {
  const original = draftFromDesign(design);
  const columns = countList(
    design.columns,
    draft.columns,
    columnOf,
    (d, o) => !same(d, o) || d.after !== null || d.using !== null,
  );
  const indexes = countList(design.indexes, draft.indexes, indexOf, (d, o) => !same(d, o));
  const checks = countList(design.checks, draft.checks, checkOf, (d, o) => !same(d, o));
  const foreignKeys = countList(
    design.foreignKeys,
    draft.foreignKeys,
    foreignKeyOf,
    (d, o) => !same(d, o),
  );
  const table = [
    !same(draft.ref, original.ref),
    draft.comment !== original.comment,
    !same(draft.options, original.options),
    !same(draft.primaryKey, original.primaryKey),
  ].filter(Boolean).length;
  return columns + indexes + checks + foreignKeys + table;
}

export function isDirty(design: TableDesign, draft: TableDraft): boolean {
  return changeCount(design, draft) > 0;
}

function duplicates(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) repeated.add(name);
    seen.add(name);
  }
  return [...repeated];
}

function nameProblems(kind: string, plural: string, names: readonly string[]): string[] {
  const problems: string[] = [];
  if (names.some((name) => name.trim() === "")) problems.push(`Every ${kind} needs a name.`);
  for (const name of duplicates(names.filter((n) => n.trim() !== ""))) {
    problems.push(`${plural} name "${name}" is used more than once.`);
  }
  return problems;
}

export function validateDraft(draft: TableDraft, features: SchemaFeatures): string[] {
  const problems: string[] = [];
  if (draft.ref.table.trim() === "") problems.push("The table needs a name.");
  problems.push(
    ...nameProblems(
      "column",
      "Column",
      draft.columns.map((c) => c.name),
    ),
  );
  if (draft.columns.some((c) => c.type.trim() === "")) problems.push("Every column needs a type.");
  problems.push(
    ...nameProblems(
      "index",
      "Index",
      draft.indexes.map((i) => i.name),
    ),
  );
  problems.push(
    ...nameProblems(
      "check",
      "Check",
      draft.checks.map((c) => c.name),
    ),
  );
  problems.push(
    ...nameProblems(
      "foreign key",
      "Foreign key",
      draft.foreignKeys.map((f) => f.name),
    ),
  );
  if (draft.checks.length > 0 && !features.checks) {
    problems.push("This server version doesn't support check constraints.");
  }
  if (draft.checks.some((c) => c.expression.trim() === "")) {
    problems.push("Every check needs an expression.");
  }
  if (!features.virtualGenerated && draft.columns.some((c) => c.generated?.kind === "virtual")) {
    problems.push("This server version doesn't support virtual generated columns.");
  }
  if (
    !features.renameColumn &&
    draft.columns.some((c) => c.originalName !== null && c.originalName !== c.name)
  ) {
    problems.push("This server version can't rename columns.");
  }
  if (!features.columnPosition && draft.columns.some((c) => c.after !== null)) {
    problems.push("This server version can't change column order.");
  }
  problems.push(...missingColumnProblems(draft));
  problems.push(...draft.indexes.flatMap(indexProblems));
  problems.push(...draft.foreignKeys.flatMap(fkColumnsMatch));
  return problems;
}

function missingColumnProblems(draft: TableDraft): string[] {
  const known = new Set(draft.columns.map((column) => column.name));
  const problems: string[] = [];
  const check = (label: string, used: readonly string[]) => {
    for (const name of used.filter((column) => column !== "" && !known.has(column))) {
      problems.push(`${label} uses the missing column "${name}".`);
    }
  };
  for (const index of draft.indexes) {
    const columns = index.parts.flatMap((part) => ("column" in part ? [part.column] : []));
    check(`Index "${index.name}"`, columns);
  }
  for (const fk of draft.foreignKeys) check(`Foreign key "${fk.name}"`, fk.columns);
  return problems;
}

export function newDraftColumn(name = ""): DraftColumn {
  return {
    name,
    type: "int",
    nullable: true,
    default: { kind: "none" },
    comment: "",
    collation: null,
    generated: null,
    autoIncrement: "none",
    onUpdate: null,
    invisible: false,
    originalName: null,
    using: null,
    after: null,
  };
}

const append = <T>(list: readonly T[], item: T): T[] => [...list, item];
const patchAt = <T>(list: readonly T[], index: number, patch: Partial<T>): T[] =>
  list.map((item, i) => (i === index ? { ...item, ...patch } : item));
const removeAt = <T>(list: readonly T[], index: number): T[] => list.filter((_, i) => i !== index);

export const addColumn = (draft: TableDraft, column: DraftColumn): TableDraft => ({
  ...draft,
  columns: append(draft.columns, column),
});
export const updateColumn = (
  draft: TableDraft,
  index: number,
  patch: Partial<DraftColumn>,
): TableDraft => ({ ...draft, columns: patchAt(draft.columns, index, patch) });
export function removeColumn(draft: TableDraft, index: number): TableDraft {
  const removed = draft.columns[index];
  const next = { ...draft, columns: removeAt(draft.columns, index) };
  return removed === undefined ? draft : withoutReferences(next, removed.name);
}

/** Like the engines: the column leaves keys and indexes (empty ones go) and its foreign keys go. */
function withoutReferences(draft: TableDraft, name: string): TableDraft {
  const indexes = draft.indexes
    .map((item) => ({
      ...item,
      parts: item.parts.filter((part) => !("column" in part && part.column === name)),
    }))
    .filter((item) => item.parts.length > 0);
  const keyless = {
    ...draft,
    indexes,
    foreignKeys: draft.foreignKeys.filter((fk) => !fk.columns.includes(name)),
  };
  if (keyless.primaryKey === null) return keyless;
  return setPrimaryKey(
    keyless,
    keyless.primaryKey.columns.filter((column) => column !== name),
  );
}

/** Renames a column and every key, index, foreign key and position that points at it. */
export function renameColumn(draft: TableDraft, index: number, to: string): TableDraft {
  const from = draft.columns[index]?.name;
  if (from === undefined || from === to) return draft;
  const swap = (name: string) => (name === from ? to : name);
  return {
    ...draft,
    columns: draft.columns.map((column, i) =>
      i === index
        ? { ...column, name: to }
        : column.after === from
          ? { ...column, after: to }
          : column,
    ),
    primaryKey:
      draft.primaryKey === null
        ? null
        : { ...draft.primaryKey, columns: draft.primaryKey.columns.map(swap) },
    indexes: draft.indexes.map((item) => ({
      ...item,
      parts: item.parts.map((part) =>
        "column" in part ? { ...part, column: swap(part.column) } : part,
      ),
    })),
    foreignKeys: draft.foreignKeys.map((fk) => ({ ...fk, columns: fk.columns.map(swap) })),
  };
}

/** An empty list clears the key; the key keeps its name when its columns change. */
export function setPrimaryKey(draft: TableDraft, columns: readonly string[]): TableDraft {
  if (columns.length === 0) return { ...draft, primaryKey: null };
  return {
    ...draft,
    primaryKey: { name: draft.primaryKey?.name ?? null, columns: [...columns] },
  };
}

/** Adds the column to the key as NOT NULL, or removes it from the key. */
export function togglePrimaryKey(draft: TableDraft, name: string): TableDraft {
  const current = draft.primaryKey?.columns ?? [];
  if (current.includes(name)) {
    return setPrimaryKey(
      draft,
      current.filter((column) => column !== name),
    );
  }
  const columns = draft.columns.map((column) =>
    column.name === name ? { ...column, nullable: false } : column,
  );
  return setPrimaryKey({ ...draft, columns }, [...current, name]);
}

export type DefaultKind = DefaultValue["kind"];

export function setDefaultKind(value: DefaultValue, kind: DefaultKind): DefaultValue {
  const text = value.kind === "literal" ? value.text : value.kind === "expression" ? value.sql : "";
  switch (kind) {
    case "none":
      return { kind: "none" };
    case "null":
      return { kind: "null" };
    case "literal":
      return { kind: "literal", text };
    case "expression":
      return { kind: "expression", sql: text };
  }
}

/** Why an existing column can't be edited, or null when it can (new columns always can). */
export function columnLock(design: TableDesign, column: DraftColumn): string | null {
  if (column.originalName === null) return null;
  const original = design.columns.find((candidate) => candidate.name === column.originalName);
  if (original === undefined || original.editable) return null;
  return original.reason ?? "This column can't be edited.";
}

export type ColumnStatus = "new" | "changed" | "unchanged";

/**
 * React keys for draft rows. Existing rows keep theirs through renames and moves (originalName
 * never changes); new rows are keyed by their place among the new rows, so typing keeps focus.
 */
export function rowKeys(rows: readonly { originalName: string | null }[]): string[] {
  let added = 0;
  return rows.map((row) =>
    row.originalName === null ? `new-${added++}` : `old-${row.originalName}`,
  );
}

export function columnStatus(design: TableDesign | null, column: DraftColumn): ColumnStatus {
  const original =
    design === null || column.originalName === null
      ? undefined
      : design.columns.find((candidate) => candidate.name === column.originalName);
  if (original === undefined) return "new";
  return same(column, columnOf(original)) ? "unchanged" : "changed";
}

export function indexStatus(design: TableDesign | null, index: DraftIndex): ColumnStatus {
  const original = design?.indexes.find((candidate) => candidate.name === index.originalName);
  if (original === undefined) return "new";
  return same(index, indexOf(original)) ? "unchanged" : "changed";
}

export function foreignKeyStatus(design: TableDesign | null, fk: DraftForeignKey): ColumnStatus {
  const original = design?.foreignKeys.find((candidate) => candidate.name === fk.originalName);
  if (original === undefined) return "new";
  return same(fk, foreignKeyOf(original)) ? "unchanged" : "changed";
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

function removedCount(
  originals: readonly { name: string }[],
  drafts: readonly { originalName: string | null }[],
): number {
  const kept = new Set(drafts.map((draft) => draft.originalName));
  return originals.filter((original) => !kept.has(original.name)).length;
}

/** What the draft drops, e.g. ["2 columns", "1 index"], for naming what an apply loses. */
export function dropSummary(design: TableDesign, draft: TableDraft): string[] {
  const counts: [number, string][] = [
    [removedCount(design.columns, draft.columns), "column"],
    [removedCount(design.indexes, draft.indexes), "index"],
    [removedCount(design.foreignKeys, draft.foreignKeys), "foreign key"],
    [removedCount(design.checks, draft.checks), "check"],
  ];
  return counts.filter(([count]) => count > 0).map(([count, noun]) => plural(count, noun));
}

/** A new table starts with an auto-numbered `id` key, which is what most tables want. */
export function blankDraft(dialect: Dialect, schema: string | null): TableDraft {
  const id: DraftColumn = {
    ...newDraftColumn("id"),
    type: "bigint",
    nullable: false,
    autoIncrement: dialect === "mysql" ? "auto_increment" : "identity_by_default",
  };
  return {
    ref: { schema: dialect === "mysql" ? null : schema, table: "" },
    originalRef: null,
    comment: "",
    options: {
      engine: dialect === "mysql" ? "InnoDB" : null,
      collation: null,
      autoIncrement: null,
    },
    columns: [id],
    primaryKey: { name: null, columns: ["id"] },
    indexes: [],
    checks: [],
    foreignKeys: [],
  };
}

/** Moves a column and records where it landed, so the server can place it. */
export function moveColumn(draft: TableDraft, from: number, to: number): TableDraft {
  const moved = draft.columns[from];
  if (moved === undefined || to < 0 || to >= draft.columns.length || from === to) return draft;
  const columns = removeAt(draft.columns, from);
  const before = columns[to - 1];
  columns.splice(to, 0, { ...moved, after: before === undefined ? "first" : before.name });
  return { ...draft, columns };
}

export const addIndex = (draft: TableDraft, index: DraftIndex): TableDraft => ({
  ...draft,
  indexes: append(draft.indexes, index),
});
export const updateIndex = (
  draft: TableDraft,
  position: number,
  patch: Partial<DraftIndex>,
): TableDraft => ({ ...draft, indexes: patchAt(draft.indexes, position, patch) });
export const removeIndex = (draft: TableDraft, position: number): TableDraft => ({
  ...draft,
  indexes: removeAt(draft.indexes, position),
});

export const addForeignKey = (draft: TableDraft, fk: DraftForeignKey): TableDraft => ({
  ...draft,
  foreignKeys: append(draft.foreignKeys, fk),
});
export const updateForeignKey = (
  draft: TableDraft,
  position: number,
  patch: Partial<DraftForeignKey>,
): TableDraft => ({ ...draft, foreignKeys: patchAt(draft.foreignKeys, position, patch) });
export const removeForeignKey = (draft: TableDraft, position: number): TableDraft => ({
  ...draft,
  foreignKeys: removeAt(draft.foreignKeys, position),
});

export const addCheck = (draft: TableDraft, check: DraftCheck): TableDraft => ({
  ...draft,
  checks: append(draft.checks, check),
});
export const updateCheck = (
  draft: TableDraft,
  position: number,
  patch: Partial<DraftCheck>,
): TableDraft => ({ ...draft, checks: patchAt(draft.checks, position, patch) });
export const removeCheck = (draft: TableDraft, position: number): TableDraft => ({
  ...draft,
  checks: removeAt(draft.checks, position),
});
