import type { DefinitionKind, RoutineKind, RoutineRef } from "@dpilot/shared";

export function targetHref(target: string): string {
  return `/c/${encodeURIComponent(target)}`;
}

export function databaseHref(target: string, db: string): string {
  return `${targetHref(target)}/db/${encodeURIComponent(db)}`;
}

export const TABLE_TABS = [
  "data",
  "structure",
  "indexes",
  "foreign-keys",
  "triggers",
  "ddl",
] as const;
export type TableTab = (typeof TABLE_TABS)[number];

/** Reads `?tab=` from a search string; Data is the default for anything else. */
export function parseTableTab(search: string): TableTab {
  const value = new URLSearchParams(search).get("tab");
  return TABLE_TABS.find((tab) => tab === value) ?? "data";
}

export function tableHref(
  target: string,
  db: string,
  schema: string | null,
  table: string,
  tab: TableTab = "data",
): string {
  const scope = schema === null ? "" : `/schema/${encodeURIComponent(schema)}`;
  const path = `${databaseHref(target, db)}${scope}/table/${encodeURIComponent(table)}`;
  return tab === "data" ? path : `${path}?tab=${tab}`;
}

export function editorHref(target: string, db: string | null): string {
  return `${db === null ? targetHref(target) : databaseHref(target, db)}/query`;
}

export function newTableHref(target: string, db: string, schema: string | null): string {
  const scope = schema === null ? "" : `/schema/${encodeURIComponent(schema)}`;
  return `${databaseHref(target, db)}${scope}/new-table`;
}

export const VIEW_TABS = ["data", "columns", "definition", "dependencies"] as const;
export type ViewTab = (typeof VIEW_TABS)[number];

export const ROUTINE_TABS = ["details", "definition", "run"] as const;
export type RoutineTab = (typeof ROUTINE_TABS)[number];

const ROUTINE_KINDS: readonly RoutineKind[] = ["procedure", "function"];
const DEFINITION_KINDS: readonly DefinitionKind[] = [
  "view",
  "materialized_view",
  "procedure",
  "function",
];

/** Reads `?tab=` for the view screen; Data is the default. */
export function parseViewTab(search: string): ViewTab {
  const value = new URLSearchParams(search).get("tab");
  return VIEW_TABS.find((tab) => tab === value) ?? "data";
}

/** Reads `?tab=` for the routine screen; Details is the default. */
export function parseRoutineTab(search: string): RoutineTab {
  const value = new URLSearchParams(search).get("tab");
  return ROUTINE_TABS.find((tab) => tab === value) ?? "details";
}

function scopeHref(target: string, db: string, schema: string | null): string {
  const scope = schema === null ? "" : `/schema/${encodeURIComponent(schema)}`;
  return `${databaseHref(target, db)}${scope}`;
}

/** Builds `?a=1&b=2` from the entries that are not null, or "" when there are none. */
function searchOf(entries: readonly (readonly [string, string | null])[]): string {
  const parts = entries
    .filter((entry): entry is readonly [string, string] => entry[1] !== null)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`);
  return parts.length === 0 ? "" : `?${parts.join("&")}`;
}

export function viewHref(
  target: string,
  db: string,
  schema: string | null,
  name: string,
  tab: ViewTab = "data",
): string {
  const path = `${scopeHref(target, db, schema)}/view/${encodeURIComponent(name)}`;
  return path + searchOf([["tab", tab === "data" ? null : tab]]);
}

/** PostgreSQL overloads are told apart by `?args=` (the identity arguments, "" for none). */
export function routineHref(
  target: string,
  db: string,
  schema: string | null,
  ref: RoutineRef,
  tab: RoutineTab = "details",
): string {
  const name = encodeURIComponent(ref.name);
  const path = `${scopeHref(target, db, schema)}/routine/${ref.kind}/${name}`;
  return (
    path +
    searchOf([
      ["args", ref.args],
      ["tab", tab === "details" ? null : tab],
    ])
  );
}

export function newDefinitionHref(
  target: string,
  db: string,
  schema: string | null,
  kind: DefinitionKind,
): string {
  return `${scopeHref(target, db, schema)}/definition/new/${kind}`;
}

export function editDefinitionHref(
  target: string,
  db: string,
  schema: string | null,
  kind: DefinitionKind,
  name: string,
  args: string | null,
): string {
  const encoded = encodeURIComponent(name);
  const path = `${scopeHref(target, db, schema)}/definition/edit/${kind}/${encoded}`;
  return path + searchOf([["args", args]]);
}

/** The ER diagram of a MySQL database or a PostgreSQL schema. */
export function erdHref(target: string, db: string, schema: string | null): string {
  return `${scopeHref(target, db, schema)}/erd`;
}

/** The printable schema document of a MySQL database or a PostgreSQL schema. */
export function printHref(target: string, db: string, schema: string | null): string {
  return `${scopeHref(target, db, schema)}/print`;
}

export type ExplorerPath =
  | { kind: "target"; target: string }
  | { kind: "database"; target: string; db: string }
  | { kind: "table"; target: string; db: string; schema: string | null; table: string }
  | { kind: "view"; target: string; db: string; schema: string | null; name: string }
  | { kind: "routine"; target: string; db: string; ref: RoutineRef }
  | { kind: "new-table"; target: string; db: string; schema: string | null }
  | { kind: "erd"; target: string; db: string; schema: string | null }
  | { kind: "print"; target: string; db: string; schema: string | null }
  | {
      kind: "definition-new";
      target: string;
      db: string;
      schema: string | null;
      definitionKind: DefinitionKind;
    }
  | {
      kind: "definition-edit";
      target: string;
      db: string;
      schema: string | null;
      definitionKind: DefinitionKind;
      name: string;
      args: string | null;
    }
  | { kind: "editor"; target: string; db: string | null };

const TARGET_PATH = /^\/c\/([^/]+)\/?$/;
const DATABASE_PATH = /^\/c\/([^/]+)\/db\/([^/]+)\/?$/;
const TABLE_PATH = /^\/c\/([^/]+)\/db\/([^/]+)(?:\/schema\/([^/]+))?\/table\/([^/]+)\/?$/;
const NEW_TABLE_PATH = /^\/c\/([^/]+)\/db\/([^/]+)(?:\/schema\/([^/]+))?\/new-table\/?$/;
const EDITOR_PATH = /^\/c\/([^/]+)(?:\/db\/([^/]+))?\/query\/?$/;
const SCOPE = String.raw`^\/c\/([^/]+)\/db\/([^/]+)(?:\/schema\/([^/]+))?`;
const VIEW_PATH = new RegExp(String.raw`${SCOPE}\/view\/([^/]+)\/?$`);
const ROUTINE_PATH = new RegExp(String.raw`${SCOPE}\/routine\/([^/]+)\/([^/]+)\/?$`);
const NEW_DEFINITION_PATH = new RegExp(String.raw`${SCOPE}\/definition\/new\/([^/]+)\/?$`);
const ERD_PATH = new RegExp(String.raw`${SCOPE}\/erd\/?$`);
const PRINT_PATH = new RegExp(String.raw`${SCOPE}\/print\/?$`);
const EDIT_DEFINITION_PATH = new RegExp(
  String.raw`${SCOPE}\/definition\/edit\/([^/]+)\/([^/]+)\/?$`,
);

/** Decodes the captured segments; undefined groups stay null, a broken escape gives undefined. */
function decodeGroups(match: RegExpExecArray): (string | null)[] | undefined {
  const values: (string | null)[] = [];
  for (const raw of match.slice(1)) {
    if (raw === undefined) {
      values.push(null);
      continue;
    }
    try {
      values.push(decodeURIComponent(raw));
    } catch {
      return undefined;
    }
  }
  return values;
}

function isRoutineKind(value: string): value is RoutineKind {
  return ROUTINE_KINDS.some((kind) => kind === value);
}

function isDefinitionKind(value: string): value is DefinitionKind {
  return DEFINITION_KINDS.some((kind) => kind === value);
}

/** Paths under a database that can be scoped to a schema: definitions, diagram and print. */
function parseScopedPath(rawPath: string, search: URLSearchParams): ExplorerPath | null {
  const args = search.get("args");
  const view = VIEW_PATH.exec(rawPath);
  if (view !== null) {
    const [target, db, schema, name] = decodeGroups(view) ?? [];
    if (target == null || db == null || name == null) return null;
    return { kind: "view", target, db, schema: schema ?? null, name };
  }
  const routine = ROUTINE_PATH.exec(rawPath);
  if (routine !== null) {
    const [target, db, schema, kind, name] = decodeGroups(routine) ?? [];
    if (target == null || db == null || kind == null || name == null) return null;
    if (!isRoutineKind(kind)) return null;
    return { kind: "routine", target, db, ref: { schema: schema ?? null, kind, name, args } };
  }
  const created = NEW_DEFINITION_PATH.exec(rawPath);
  if (created !== null) {
    const [target, db, schema, kind] = decodeGroups(created) ?? [];
    if (target == null || db == null || kind == null || !isDefinitionKind(kind)) return null;
    return { kind: "definition-new", target, db, schema: schema ?? null, definitionKind: kind };
  }
  const erd = ERD_PATH.exec(rawPath);
  if (erd !== null) {
    const [target, db, schema] = decodeGroups(erd) ?? [];
    if (target == null || db == null) return null;
    return { kind: "erd", target, db, schema: schema ?? null };
  }
  const print = PRINT_PATH.exec(rawPath);
  if (print !== null) {
    const [target, db, schema] = decodeGroups(print) ?? [];
    if (target == null || db == null) return null;
    return { kind: "print", target, db, schema: schema ?? null };
  }
  const edited = EDIT_DEFINITION_PATH.exec(rawPath);
  if (edited !== null) {
    const [target, db, schema, kind, name] = decodeGroups(edited) ?? [];
    if (target == null || db == null || kind == null || name == null) return null;
    if (!isDefinitionKind(kind)) return null;
    const scope = { target, db, schema: schema ?? null };
    return { kind: "definition-edit", ...scope, definitionKind: kind, name, args };
  }
  return null;
}

/**
 * Reads the explorer, grid and editor paths from the raw, still-encoded pathname, plus the
 * search when a routine's `?args=` matters. wouter's params are decoded with decodeURI,
 * which can't tell `%2F` in a name from `/`.
 */
export function parseExplorerPath(rawUrl: string): ExplorerPath | null {
  const at = rawUrl.indexOf("?");
  const rawPath = at === -1 ? rawUrl : rawUrl.slice(0, at);
  const scoped = parseScopedPath(rawPath, new URLSearchParams(at === -1 ? "" : rawUrl.slice(at)));
  if (scoped !== null) return scoped;
  const table = TABLE_PATH.exec(rawPath);
  if (table !== null) {
    const groups = decodeGroups(table);
    const [target, db, schema, name] = groups ?? [];
    if (target == null || db == null || name == null) return null;
    return { kind: "table", target, db, schema: schema ?? null, table: name };
  }
  const newTable = NEW_TABLE_PATH.exec(rawPath);
  if (newTable !== null) {
    const [target, db, schema] = decodeGroups(newTable) ?? [];
    return target == null || db == null
      ? null
      : { kind: "new-table", target, db, schema: schema ?? null };
  }
  const editor = EDITOR_PATH.exec(rawPath);
  if (editor !== null) {
    const [target, db] = decodeGroups(editor) ?? [];
    return target == null ? null : { kind: "editor", target, db: db ?? null };
  }
  const database = DATABASE_PATH.exec(rawPath);
  if (database !== null) {
    const [target, db] = decodeGroups(database) ?? [];
    return target == null || db == null ? null : { kind: "database", target, db };
  }
  const targetOnly = TARGET_PATH.exec(rawPath);
  if (targetOnly === null) return null;
  const [target] = decodeGroups(targetOnly) ?? [];
  return target == null ? null : { kind: "target", target };
}
