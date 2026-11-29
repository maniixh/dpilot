import type {
  ApplyResult,
  DesignApplyRequest,
  DesignPreviewRequest,
  Dialect,
  EngineId,
  SchemaOptions,
  SchemaPreview,
  TableDesign,
  TableDraft,
  TableOpRequest,
  TableRef,
  TargetId,
} from "@dpilot/shared";
import type { AdapterContext } from "../engines/types.ts";
import type { Explorer } from "../explorer/types.ts";
import { diff } from "./design-diff.ts";
import { buildMysql } from "./mysql-ddl.ts";
import { buildPostgres } from "./postgres-ddl.ts";
import { buildTableOp } from "./table-ops.ts";
import { type SchemaAdapter, SchemaError } from "./types.ts";

export interface SchemaService {
  design(target: TargetId, db: string, ref: TableRef): Promise<TableDesign>;
  ddl(target: TargetId, db: string, ref: TableRef): Promise<string>;
  options(target: TargetId, db: string): Promise<SchemaOptions>;
  preview(target: TargetId, db: string, request: DesignPreviewRequest): Promise<SchemaPreview>;
  apply(target: TargetId, db: string, request: DesignApplyRequest): Promise<ApplyResult>;
  tablePreview(target: TargetId, db: string, request: TableOpRequest): Promise<SchemaPreview>;
  tableApply(target: TargetId, db: string, request: TableOpRequest): Promise<ApplyResult>;
}

export type SchemaHost = Pick<Explorer, "schema" | "invalidate">;

const READ_ONLY_MESSAGE = "This connection is read-only, so its structure can't be changed.";

export function dialectOf(engine: EngineId): Dialect {
  return engine === "postgres" ? "postgres" : "mysql";
}

/** Diffs and builds the statements for a draft; preview and apply both come through here. */
export async function buildDraftPreview(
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

function requireWritable(ctx: AdapterContext): void {
  if (ctx.readOnly) throw new SchemaError("read_only", READ_ONLY_MESSAGE);
}

function confirmationRequired(preview: SchemaPreview): SchemaError {
  return new SchemaError(
    "confirmation_required",
    preview.destructiveReasons.join(" ") || "This change needs confirmation.",
    preview.statements,
  );
}

/** A new table has no version; an existing one must carry the version it was read at. */
async function readOriginal(
  adapter: SchemaAdapter,
  db: string,
  request: DesignPreviewRequest,
): Promise<TableDesign | null> {
  const { draft, version } = request;
  if (draft.originalRef === null) {
    if (version !== null) {
      throw new SchemaError("invalid_request", "A new table has no version.");
    }
    return null;
  }
  if (version === null) {
    throw new SchemaError("invalid_request", "An existing table needs the version it was read at.");
  }
  return adapter.design(db, draft.originalRef);
}

/** MySQL tables live in the URL's database, so a ref's schema must never retarget the op. */
function resolvedRef(engine: EngineId, ref: TableRef): TableRef {
  if (engine !== "postgres") return { schema: null, table: ref.table };
  return { schema: ref.schema ?? "public", table: ref.table };
}

export function createSchemaService(host: SchemaHost): SchemaService {
  /** Runs a change on the target's schema adapter; a read-only target is refused first. */
  function change<T>(
    target: TargetId,
    use: (adapter: SchemaAdapter, engine: EngineId) => Promise<T>,
  ): Promise<T> {
    return host.schema(target, async (adapter, ctx, engine) => {
      requireWritable(ctx);
      return use(adapter, engine);
    });
  }

  /** Runs the statements, then drops caches they may have made stale, even after a failure. */
  async function execute(
    target: TargetId,
    adapter: SchemaAdapter,
    engine: EngineId,
    db: string,
    preview: SchemaPreview,
    confirmed: boolean,
  ): Promise<ApplyResult> {
    if (preview.destructive && !confirmed) throw confirmationRequired(preview);
    if (preview.statements.length === 0) return { applied: [] };
    try {
      return await adapter.run(db, preview.statements, engine === "postgres");
    } finally {
      host.invalidate(target, db);
    }
  }

  return {
    design: (target, db, ref) => host.schema(target, (adapter) => adapter.design(db, ref)),
    ddl: (target, db, ref) => host.schema(target, (adapter) => adapter.ddl(db, ref)),
    options: (target, db) => host.schema(target, (adapter) => adapter.options(db)),

    preview: (target, db, request) =>
      change(target, async (adapter, engine) => {
        const original = await readOriginal(adapter, db, request);
        return buildDraftPreview(adapter, engine, db, original, request.draft);
      }),

    apply: (target, db, request) =>
      change(target, async (adapter, engine) => {
        const original = await readOriginal(adapter, db, request);
        if (original !== null && original.version !== request.version) {
          throw new SchemaError(
            "stale_design",
            "The table changed since it was opened. Reload it, then make your changes again.",
          );
        }
        const preview = await buildDraftPreview(adapter, engine, db, original, request.draft);
        return execute(target, adapter, engine, db, preview, request.confirmed);
      }),

    tablePreview: (target, _db, request) =>
      change(target, async (_adapter, engine) => {
        return buildTableOp(dialectOf(engine), resolvedRef(engine, request.ref), request.op);
      }),

    tableApply: (target, db, request) =>
      change(target, async (adapter, engine) => {
        const preview = buildTableOp(
          dialectOf(engine),
          resolvedRef(engine, request.ref),
          request.op,
        );
        return execute(target, adapter, engine, db, preview, request.confirmed ?? false);
      }),
  };
}
