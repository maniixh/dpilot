import type {
  Dialect,
  DraftColumn,
  DraftIndex,
  EngineId,
  SchemaPreview,
  TableDesign,
  TableDraft,
  TableRef,
} from "@dpilot/shared";
import { diff } from "../schema/design-diff.ts";
import { buildMysql } from "../schema/mysql-ddl.ts";
import { buildPostgres } from "../schema/postgres-ddl.ts";
import type { SchemaAdapter } from "../schema/types.ts";

export function dialectOf(engine: EngineId): Dialect {
  return engine === "postgres" ? "postgres" : "mysql";
}

export function refFor(engine: EngineId, table: string): TableRef {
  return { schema: engine === "postgres" ? "public" : null, table };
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
export async function previewDraft(
  adapter: SchemaAdapter,
  engine: EngineId,
  db: string,
  original: TableDesign | null,
  draft: TableDraft,
): Promise<SchemaPreview> {
  const dialect = dialectOf(engine);
  const userTypes = await adapter.userTypes(db, draft.ref.schema);
  const changes = diff(original, draft, { dialect, userTypes });
  const { features } = await adapter.options(db);
  const literal = await adapter.literalMode(db);
  const context = {
    ref: original?.ref ?? draft.ref,
    draft,
    original,
    literal,
    features,
    incoming: original?.incomingForeignKeys ?? [],
  };
  return dialect === "postgres"
    ? buildPostgres(changes, { ...context, userTypes })
    : buildMysql(changes, { ...context, flavor: engine === "mariadb" ? "mariadb" : "mysql" });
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
