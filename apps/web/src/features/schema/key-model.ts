import type {
  Dialect,
  DraftForeignKey,
  DraftIndex,
  FkAction,
  IndexDesign,
  IndexPart,
  TableDraft,
} from "@dpilot/shared";

export type IndexMethod = IndexDesign["method"];
type ColumnPart = Extract<IndexPart, { column: string }>;

const KINDS: Record<Dialect, readonly IndexMethod[]> = {
  mysql: ["btree", "fulltext", "spatial"],
  postgres: ["btree", "hash", "gin", "gist", "brin", "fulltext"],
};

export const indexKinds = (dialect: Dialect): readonly IndexMethod[] => KINDS[dialect];

export const fkActions = (dialect: Dialect): readonly FkAction[] =>
  dialect === "postgres"
    ? ["no_action", "restrict", "cascade", "set_null", "set_default"]
    : ["no_action", "restrict", "cascade", "set_null"];

export function canBeUnique(dialect: Dialect, method: IndexMethod): boolean {
  return method === "btree" || (dialect === "mysql" && method === "hash");
}

/** What each part of an index can say: its sort direction and (MySQL) a prefix length. */
export function partCapabilities(
  dialect: Dialect,
  method: IndexMethod,
): { direction: boolean; length: boolean } {
  return { direction: method === "btree", length: dialect === "mysql" && method === "btree" };
}

const isColumnPart = (part: IndexPart): part is ColumnPart => "column" in part;

const columnsOf = (index: DraftIndex): string[] =>
  index.parts.filter(isColumnPart).map((part) => part.column);

function freeName(stem: string, used: readonly string[]): string {
  let n = 1;
  while (used.includes(`${stem}_${n}`)) n += 1;
  return `${stem}_${n}`;
}

export function newDraftIndex(draft: TableDraft, column: string): DraftIndex {
  return {
    name: freeName(
      "idx",
      draft.indexes.map((item) => item.name),
    ),
    unique: false,
    method: "btree",
    parts: [{ column, direction: "asc", length: null }],
    predicate: null,
    fulltextConfig: null,
    originalName: null,
  };
}

/** Switches the kind and drops whatever the new kind can't carry (unique, order, prefixes). */
export function setIndexMethod(
  dialect: Dialect,
  index: DraftIndex,
  method: IndexMethod,
  defaultConfig: string,
): DraftIndex {
  const can = partCapabilities(dialect, method);
  return {
    ...index,
    method,
    unique: canBeUnique(dialect, method) ? index.unique : false,
    fulltextConfig:
      dialect === "postgres" && method === "fulltext"
        ? (index.fulltextConfig ?? defaultConfig)
        : null,
    parts: index.parts.map((part) =>
      isColumnPart(part)
        ? {
            ...part,
            direction: can.direction ? part.direction : "asc",
            length: can.length ? part.length : null,
          }
        : part,
    ),
  };
}

/** Appends the column unless the index already has it. */
export function addIndexPart(index: DraftIndex, column: string): DraftIndex {
  if (columnsOf(index).includes(column)) return index;
  return { ...index, parts: [...index.parts, { column, direction: "asc", length: null }] };
}

export function updateIndexPart(
  index: DraftIndex,
  position: number,
  patch: Partial<ColumnPart>,
): DraftIndex {
  const part = index.parts[position];
  if (part === undefined || !isColumnPart(part)) return index;
  return {
    ...index,
    parts: index.parts.map((item, i) => (i === position ? { ...part, ...patch } : item)),
  };
}

export const removeIndexPart = (index: DraftIndex, position: number): DraftIndex => ({
  ...index,
  parts: index.parts.filter((_, i) => i !== position),
});

export function moveIndexPart(index: DraftIndex, from: number, to: number): DraftIndex {
  const moved = index.parts[from];
  if (moved === undefined || to < 0 || to >= index.parts.length || from === to) return index;
  const parts = index.parts.filter((_, i) => i !== from);
  parts.splice(to, 0, moved);
  return { ...index, parts };
}

export function indexProblems(index: DraftIndex): string[] {
  const problems: string[] = [];
  if (index.parts.length === 0) problems.push(`Index "${index.name}" needs at least one column.`);
  const columns = columnsOf(index);
  for (const column of new Set(columns.filter((name, i) => columns.indexOf(name) !== i))) {
    problems.push(`Index "${index.name}" uses the column "${column}" more than once.`);
  }
  if (columns.includes("")) problems.push(`Index "${index.name}" has a column left unchosen.`);
  return problems;
}

export function newDraftForeignKey(draft: TableDraft, dialect: Dialect): DraftForeignKey {
  return {
    name: freeName(
      "fk",
      draft.foreignKeys.map((item) => item.name),
    ),
    columns: [""],
    refSchema: dialect === "postgres" ? draft.ref.schema : null,
    refTable: "",
    refColumns: [""],
    onDelete: "no_action",
    onUpdate: "no_action",
    originalName: null,
  };
}

/** Points the key at another table; the referenced columns are chosen again only on a change. */
export function setFkTarget(
  fk: DraftForeignKey,
  refSchema: string | null,
  refTable: string,
): DraftForeignKey {
  if (fk.refSchema === refSchema && fk.refTable === refTable) return fk;
  return { ...fk, refSchema, refTable, refColumns: fk.columns.map(() => "") };
}

export const addFkPair = (fk: DraftForeignKey): DraftForeignKey => ({
  ...fk,
  columns: [...fk.columns, ""],
  refColumns: [...fk.refColumns, ""],
});

export function updateFkPair(
  fk: DraftForeignKey,
  position: number,
  patch: { column?: string; refColumn?: string },
): DraftForeignKey {
  const set = (list: readonly string[], value: string | undefined) =>
    list.map((item, i) => (i === position && value !== undefined ? value : item));
  return {
    ...fk,
    columns: set(fk.columns, patch.column),
    refColumns: set(fk.refColumns, patch.refColumn),
  };
}

export function removeFkPair(fk: DraftForeignKey, position: number): DraftForeignKey {
  if (fk.columns.length <= 1) return fk;
  const without = (list: readonly string[]) => list.filter((_, i) => i !== position);
  return { ...fk, columns: without(fk.columns), refColumns: without(fk.refColumns) };
}

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** Keys for rows that are only a numbered slot (part 1, pair 2): they hold no state of their own. */
export const slotKeys = (count: number): string[] =>
  Array.from({ length: count }, (_, slot) => `slot-${slot}`);

/** Problems that stop a foreign key from being applied. */
export function fkColumnsMatch(fk: DraftForeignKey): string[] {
  const problems: string[] = [];
  if (fk.refTable === "") problems.push(`Foreign key "${fk.name}" needs a referenced table.`);
  if (fk.columns.length !== fk.refColumns.length) {
    problems.push(
      `Foreign key "${fk.name}" has ${plural(fk.columns.length, "column")} but ` +
        `${plural(fk.refColumns.length, "referenced column")}.`,
    );
  } else if ([...fk.columns, ...fk.refColumns].includes("")) {
    problems.push(`Foreign key "${fk.name}" needs a column on both sides of every column pair.`);
  }
  return problems;
}

const TYPE_ALIASES: Record<string, string> = {
  integer: "int",
  int4: "int",
  int8: "bigint",
  int2: "smallint",
  serial: "int",
  bigserial: "bigint",
  smallserial: "smallint",
  "character varying": "varchar",
  character: "char",
  bool: "boolean",
};

function typeFamily(type: string): string {
  const bare = type
    .toLowerCase()
    .replace(/\(.*?\)/g, "")
    .replace(/\bzerofill\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const unsigned = bare.endsWith(" unsigned");
  const name = unsigned ? bare.slice(0, -" unsigned".length) : bare;
  return `${TYPE_ALIASES[name] ?? name}${unsigned ? " unsigned" : ""}`;
}

/** Same type family once widths, lengths and aliases are ignored; a cheap hint, not the server. */
export const typesCompatible = (a: string, b: string): boolean => typeFamily(a) === typeFamily(b);

export function fkTypeWarnings(
  fk: DraftForeignKey,
  localTypes: Readonly<Record<string, string>>,
  refTypes: Readonly<Record<string, string>>,
): string[] {
  const warnings: string[] = [];
  fk.columns.forEach((column, position) => {
    const refColumn = fk.refColumns[position];
    const local = localTypes[column];
    const remote = refColumn === undefined ? undefined : refTypes[refColumn];
    if (local === undefined || remote === undefined || typesCompatible(local, remote)) return;
    warnings.push(`"${column}" (${local}) and "${refColumn}" (${remote}) have different types.`);
  });
  return warnings;
}

/** Why an existing item can't be edited, or null; new items and unknown names can always be. */
export function lockOf(
  originals: readonly { name: string; editable: boolean; reason: string | null }[],
  originalName: string | null,
  fallback: string,
): string | null {
  const original = originals.find((item) => item.name === originalName);
  return original === undefined || original.editable ? null : (original.reason ?? fallback);
}
