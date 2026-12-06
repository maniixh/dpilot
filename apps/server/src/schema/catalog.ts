import type { ApplyResult } from "@dpilot/shared";
import type { ConnectionConfig } from "../connections/types.ts";
import { classifyError } from "../engines/errors.ts";
import type {
  AdapterContext,
  SqlClient,
  SqlClientFactory,
  SqlResult,
  SqlTransaction,
} from "../engines/types.ts";
import { SchemaError } from "./types.ts";

/** Runs a catalog read; schema errors pass through, anything else becomes a TargetError. */
export async function guardedSchema<T>(
  config: ConnectionConfig,
  ctx: AdapterContext,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof SchemaError) throw error;
    throw classifyError(error, config, ctx);
  }
}

/** One client per database: a session is bound to its database (always on Postgres). */
export interface ClientCache {
  get(db: string): SqlClient;
  closeDatabase(db: string): Promise<void>;
  close(): Promise<void>;
}

export function clientCache(config: ConnectionConfig, factory: SqlClientFactory): ClientCache {
  const clients = new Map<string, SqlClient>();
  return {
    get(db) {
      let client = clients.get(db);
      if (!client) {
        client = factory(config, db);
        clients.set(db, client);
      }
      return client;
    },
    async closeDatabase(db) {
      const client = clients.get(db);
      clients.delete(db);
      await client?.close();
    },
    async close() {
      const open = [...clients.values()];
      clients.clear();
      await Promise.all(open.map((client) => client.close()));
    },
  };
}

function ddlFailed(
  error: unknown,
  config: ConnectionConfig,
  ctx: AdapterContext,
  statements: readonly string[],
  failedAt: number,
  atomic: boolean,
  applied: string[],
): Error {
  const target = classifyError(error, config, ctx);
  // A lost connection mid-way still owes the caller the list of what already ran.
  const partlyApplied = !atomic && applied.length > 0;
  if (target.code !== "query_failed" && !partlyApplied) return target;
  const statement = statements[failedAt] ?? "";
  // A rolled-back transaction ran nothing, so every other statement is unrun.
  const notRun = atomic
    ? statements.filter((_, index) => index !== failedAt)
    : statements.slice(failedAt + 1);
  return new SchemaError(
    "ddl_failed",
    target.message,
    null,
    { error: "ddl_failed", message: target.message, statement, applied, notRun },
    null,
    { cause: target },
  );
}

/** Checks run alongside the statements of an atomic run, inside its transaction. */
export interface RunChecks {
  /** Throws (a SchemaError passes through unchanged) to roll back after a statement. */
  afterStatement(result: SqlResult): void;
  /** Runs right after BEGIN, before any statement. */
  start(tx: SqlTransaction): Promise<void>;
  /** Runs after every statement, just before COMMIT. */
  finish(tx: SqlTransaction): Promise<void>;
}

/**
 * Runs statements in order. `atomic` wraps them in one transaction, so a failure leaves
 * nothing applied; otherwise earlier statements stay applied and are reported. `checks`
 * apply to atomic runs only.
 */
export async function runStatements(
  config: ConnectionConfig,
  ctx: AdapterContext,
  client: SqlClient,
  statements: readonly string[],
  atomic: boolean,
  checks: Partial<RunChecks> = {},
): Promise<ApplyResult> {
  let index = 0;
  const applied: string[] = [];
  try {
    if (atomic) {
      await client.transaction(async (tx) => {
        await checks.start?.(tx);
        for (index = 0; index < statements.length; index++) {
          const result = await tx.execute(statements[index] ?? "");
          checks.afterStatement?.(result);
        }
        await checks.finish?.(tx);
      });
      return { applied: [...statements] };
    }
    for (index = 0; index < statements.length; index++) {
      const statement = statements[index] ?? "";
      await client.execute(statement);
      applied.push(statement);
    }
    return { applied };
  } catch (error) {
    if (error instanceof SchemaError) throw error;
    throw ddlFailed(error, config, ctx, statements, index, atomic, applied);
  }
}
