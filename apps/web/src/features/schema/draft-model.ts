import type {
  CheckDesign,
  ColumnDesign,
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
    options: design.options,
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
export const removeColumn = (draft: TableDraft, index: number): TableDraft => ({
  ...draft,
  columns: removeAt(draft.columns, index),
});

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
