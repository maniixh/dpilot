import type {
  DraftColumn,
  DraftIndex,
  EngineId,
  RoutineKind,
  RoutineRef,
  SchemaPreview,
  TableDesign,
  TableDraft,
  TableRef,
} from "@dpilot/shared";
import { buildDraftPreview, dialectOf } from "../schema/service.ts";
import type { SchemaAdapter } from "../schema/types.ts";

export { dialectOf };

export function refFor(engine: EngineId, table: string): TableRef {
  return { schema: engine === "postgres" ? "public" : null, table };
}

/** A routine in the open database or `public`; `args` are PostgreSQL identity arguments. */
export function routineRefFor(
  engine: EngineId,
  kind: RoutineKind,
  name: string,
  args: string | null = engine === "postgres" ? "" : null,
): RoutineRef {
  return { schema: engine === "postgres" ? "public" : null, kind, name, args };
}

export function column(name: string, type: string, extra: Partial<DraftColumn> = {}): DraftColumn {
  return {
    name,
    type,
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
    ...extra,
  };
}

export function index(
  name: string,
  parts: DraftIndex["parts"],
  extra: Partial<DraftIndex> = {},
): DraftIndex {
  return {
    name,
    unique: false,
    method: "btree",
    parts,
    predicate: null,
    fulltextConfig: null,
    originalName: null,
    ...extra,
  };
}

export function newDraft(ref: TableRef, columns: DraftColumn[], extra: Partial<TableDraft> = {}) {
  const draft: TableDraft = {
    ref,
    originalRef: null,
    comment: "",
    options: { engine: null, collation: null, autoIncrement: null },
    columns,
    primaryKey: null,
    indexes: [],
    checks: [],
    foreignKeys: [],
    ...extra,
  };
  return draft;
}

/** The draft an editor starts from: every item remembers its original name. */
export function draftOf(design: TableDesign): TableDraft {
  return {
    ref: design.ref,
    originalRef: design.ref,
    comment: design.comment,
    options: design.options,
    columns: design.columns.map(({ editable: _e, reason: _r, ...rest }) => ({
      ...rest,
      originalName: rest.name,
      using: null,
      after: null,
    })),
    primaryKey: design.primaryKey,
    indexes: design.indexes.map(({ editable: _e, reason: _r, ...rest }) => ({
      ...rest,
      originalName: rest.name,
    })),
    checks: design.checks.map(({ editable: _e, reason: _r, ...rest }) => ({
      ...rest,
      originalName: rest.name,
    })),
    foreignKeys: design.foreignKeys.map(({ editable: _e, reason: _r, ...rest }) => ({
      ...rest,
      originalName: rest.name,
    })),
  };
}

/** Diffs and builds exactly as the schema service will. */
export function previewDraft(
  adapter: SchemaAdapter,
  engine: EngineId,
  db: string,
  original: TableDesign | null,
  draft: TableDraft,
): Promise<SchemaPreview> {
  return buildDraftPreview(adapter, engine, db, original, draft);
}
export async function applyDraft(
  adapter: SchemaAdapter,
  engine: EngineId,
  db: string,
  original: TableDesign | null,
  draft: TableDraft,
): Promise<string[]> {
  const preview = await previewDraft(adapter, engine, db, original, draft);
  const result = await adapter.run(db, preview.statements, engine === "postgres");
  return result.applied;
}
