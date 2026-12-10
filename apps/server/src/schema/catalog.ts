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

export type PreflightOutcome = "single" | "multiple" | "other";

const MYSQL_WRONG_COUNT = "ERR_MYSQL_WRONG_NUMBER_OF_PARAMETERS_PROVIDED";

/**
 * How the server answered a statement sent with one bound parameter it doesn't use. The driver
 * prepares and then executes it, so this relies on the server refusing to bind: when it does,
 * nothing ran. One statement fails for the parameter itself: PostgreSQL can't type
 * `$1` (42P18); MySQL won't prepare a routine statement (1295) or Bun finds the parameter
 * count wrong. Several statements fail to prepare: PostgreSQL says so, MySQL reports a syntax
 * error (1064), which a single statement with a real syntax error also gives.
 */
export function preflightOutcome(dialect: "mysql" | "postgres", error: unknown): PreflightOutcome {
  if (!(error instanceof Error)) return "other";
  const { errno, code } = error as Error & { errno?: unknown; code?: unknown };
  if (dialect === "postgres") {
    if (/cannot insert multiple commands into a prepared statement/i.test(error.message)) {
      return "multiple";
    }
    return errno === "42P18" ? "single" : "other";
  }
  if (errno === 1295 || code === MYSQL_WRONG_COUNT) return "single";
  return errno === 1064 ? "multiple" : "other";
}

/**
 * PostgreSQL names several statements outright. MySQL's 1064 is also a plain syntax error in one
 * statement, so its message is kept.
 */
function multipleMessage(dialect: "mysql" | "postgres", error: unknown): string {
  if (dialect === "postgres") return "Write exactly one statement.";
  const detail = error instanceof Error ? error.message : String(error);
  return `The server couldn't read this as exactly one statement: ${detail}`;
}

async function preflight(
  client: SqlClient,
  statement: string,
  dialect: "mysql" | "postgres",
): Promise<{ outcome: PreflightOutcome | "ran"; error: unknown }> {
  try {
    await client.query(statement, ["x"]);
    return { outcome: "ran", error: null };
  } catch (error) {
    return { outcome: preflightOutcome(dialect, error), error };
  }
}

/**
 * Runs definition statements after checking that each holds exactly one statement. Each is first
 * sent with one dummy parameter it doesn't use, relying on the server refusing to bind it: a
 * single statement fails for the unused parameter, and several statements fail to prepare at
 * all, even ones a text query would run one after another (COMMIT included). Only when the text
 * has a placeholder of its own can the server bind it, and then that statement may have run.
 * Nothing else runs unless every statement passes.
 */
export async function runDefinitionStatements(
  config: ConnectionConfig,
  ctx: AdapterContext,
  client: SqlClient,
  statements: readonly string[],
  atomic: boolean,
  checks: Partial<RunChecks> = {},
): Promise<ApplyResult> {
  const dialect = config.engine === "postgres" ? "postgres" : "mysql";
  for (let index = 0; index < statements.length; index++) {
    const { outcome, error } = await preflight(client, statements[index] ?? "", dialect);
    if (outcome === "multiple") {
      throw new SchemaError("invalid_request", multipleMessage(dialect, error));
    }
    if (outcome === "ran") {
      // The server bound the dummy parameter, so the text had a placeholder and may have run.
      throw new SchemaError(
        "invalid_request",
        "The definition has a parameter placeholder (? or $1), so the server may have run it during the single-statement check. Check the object, then remove the placeholder.",
      );
    }
    if (outcome === "other") throw ddlFailed(error, config, ctx, statements, index, true, []);
  }
  return runStatements(config, ctx, client, statements, atomic, checks);
}
