import type {
  ApplyResult,
  DatabaseOpRequest,
  DesignApplyRequest,
  DesignPreviewRequest,
  Dialect,
  EngineId,
  SchemaOpRequest,
  SchemaOptions,
  SchemaPreview,
  TableDesign,
  TableDraft,
  TableOpRequest,
  TableRef,
  TargetId,
  TriggerOpRequest,
} from "@dpilot/shared";
import type { AdapterContext } from "../engines/types.ts";
import type { Explorer } from "../explorer/types.ts";
import { buildDatabaseOp, buildSchemaOp } from "./database-ops.ts";
import { diff } from "./design-diff.ts";
import { buildMysql } from "./mysql-ddl.ts";
import { buildPostgres } from "./postgres-ddl.ts";
import { buildTableOp } from "./table-ops.ts";
import { buildTrigger } from "./triggers.ts";
import { type SchemaAdapter, SchemaError } from "./types.ts";

export interface SchemaService {
  design(target: TargetId, db: string, ref: TableRef): Promise<TableDesign>;
  ddl(target: TargetId, db: string, ref: TableRef): Promise<string>;
  options(target: TargetId, db: string): Promise<SchemaOptions>;
  preview(target: TargetId, db: string, request: DesignPreviewRequest): Promise<SchemaPreview>;
  apply(target: TargetId, db: string, request: DesignApplyRequest): Promise<ApplyResult>;
  tablePreview(target: TargetId, db: string, request: TableOpRequest): Promise<SchemaPreview>;
  tableApply(target: TargetId, db: string, request: TableOpRequest): Promise<ApplyResult>;
  databasePreview(target: TargetId, request: DatabaseOpRequest): Promise<SchemaPreview>;
  databaseApply(target: TargetId, request: DatabaseOpRequest): Promise<ApplyResult>;
  schemaPreview(target: TargetId, db: string, request: SchemaOpRequest): Promise<SchemaPreview>;
  schemaApply(target: TargetId, db: string, request: SchemaOpRequest): Promise<ApplyResult>;
  triggerPreview(target: TargetId, db: string, request: TriggerOpRequest): Promise<SchemaPreview>;
  triggerApply(target: TargetId, db: string, request: TriggerOpRequest): Promise<ApplyResult>;
}

export type SchemaHost = Pick<Explorer, "schema" | "invalidate" | "forgetDatabase" | "resolve">;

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
  engine: EngineId,
  db: string,
  request: DesignPreviewRequest,
): Promise<TableDesign | null> {
  const { draft, version } = request;
  if (engine !== "postgres" && (draft.ref.schema !== null || draft.originalRef?.schema)) {
    throw new SchemaError("invalid_request", "A MySQL table belongs to the open database.");
  }
  if (draft.originalRef === null) {
    if (version !== null) {
      throw new SchemaError("invalid_request", "A new table has no version.");
    }
    return null;
  }
  if (version === null) {
    throw new SchemaError("invalid_request", "An existing table needs the version it was read at.");
  }
  const original = await adapter.design(db, draft.originalRef);
  if (original.version !== version) {
    throw new SchemaError(
      "stale_design",
      "The table changed since it was opened. Reload it, then make your changes again.",
    );
  }
  return original;
}

/** MySQL tables live in the URL's database, so a ref's schema must never retarget the op. */
function resolvedRef(engine: EngineId, ref: TableRef): TableRef {
  if (engine !== "postgres") return { schema: null, table: ref.table };
  return { schema: ref.schema ?? "public", table: ref.table };
}

/** Database statements run on a database that stays: the configured one, or an always-present one. */
function maintenanceDatabase(engine: EngineId, configured: string | null): string {
  return configured ?? (engine === "postgres" ? "postgres" : "information_schema");
}

function requirePostgres(engine: EngineId): void {
  if (engine === "postgres") return;
  throw new SchemaError(
    "unsupported",
    "Only Postgres has schemas.",
    null,
    null,
    "Only Postgres has schemas.",
  );
}

export function createSchemaService(host: SchemaHost): SchemaService {
  async function databasePreview(
    target: TargetId,
    request: DatabaseOpRequest,
  ): Promise<{ preview: SchemaPreview; db: string; engine: EngineId }> {
    const { config } = await host.resolve(target);
    return change(target, async (adapter, engine) => {
      const db = maintenanceDatabase(engine, config.database);
      const { features } = await adapter.options(db);
      const preview = buildDatabaseOp(
        dialectOf(engine),
        request.op,
        await adapter.literalMode(db),
        { current: config.database, forceSupported: features.dropDatabaseForce },
      );
      return { preview, db, engine };
    });
  }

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

  /** Reads the table's triggers (and who else uses the target's function), then builds the op. */
  async function triggerPlan(
    adapter: SchemaAdapter,
    engine: EngineId,
    db: string,
    request: TriggerOpRequest,
  ): Promise<SchemaPreview> {
    const ref = resolvedRef(engine, request.ref);
    const { triggers } = await adapter.design(db, ref);
    const target = triggers.find(
      (item) => item.name === (request.originalName ?? request.trigger.name),
    );
    const fn = request.op === "create" ? null : (target?.functionName ?? null);
    const users = fn !== null && target?.managed ? await adapter.functionUsers(db, ref, fn) : 0;
    const takenFunctions =
      request.op === "drop" ? new Set<string>() : await adapter.managedFunctionNames(db, ref);
    return buildTrigger(dialectOf(engine), request, {
      ref,
      triggers,
      functionInUse: users > 1,
      takenFunctions,
    });
  }

  return {
    design: (target, db, ref) => host.schema(target, (adapter) => adapter.design(db, ref)),
    ddl: (target, db, ref) => host.schema(target, (adapter) => adapter.ddl(db, ref)),
    options: (target, db) => host.schema(target, (adapter) => adapter.options(db)),

    preview: (target, db, request) =>
      change(target, async (adapter, engine) => {
        const original = await readOriginal(adapter, engine, db, request);
        return buildDraftPreview(adapter, engine, db, original, request.draft);
      }),

    apply: (target, db, request) =>
      change(target, async (adapter, engine) => {
        const original = await readOriginal(adapter, engine, db, request);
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

    databasePreview: async (target, request) => (await databasePreview(target, request)).preview,

    databaseApply: async (target, request) => {
      const { preview, db, engine } = await databasePreview(target, request);
      if (preview.destructive && request.confirmed !== true) throw confirmationRequired(preview);
      const { kind } = request.op;
      // Postgres refuses to drop or rename a database that has open sessions, ours included.
      if (engine === "postgres" && (kind === "drop" || kind === "rename")) {
        await host.forgetDatabase(target, request.op.name);
      }
      try {
        return await change(target, (adapter) => adapter.run(db, preview.statements, false));
      } finally {
        host.invalidate(target, request.op.name);
      }
    },

    schemaPreview: (target, _db, request) =>
      change(target, async (_adapter, engine) => {
        requirePostgres(engine);
        return buildSchemaOp(request.op);
      }),

    schemaApply: (target, db, request) =>
      change(target, async (adapter, engine) => {
        requirePostgres(engine);
        const preview = buildSchemaOp(request.op);
        return execute(target, adapter, engine, db, preview, request.confirmed ?? false);
      }),

    triggerPreview: (target, db, request) =>
      change(target, (adapter, engine) => triggerPlan(adapter, engine, db, request)),

    triggerApply: (target, db, request) =>
      change(target, async (adapter, engine) => {
        const preview = await triggerPlan(adapter, engine, db, request);
        return execute(target, adapter, engine, db, preview, request.confirmed ?? false);
      }),
  };
}
