import { SQL } from "bun";
import type { ConnectionConfig } from "../connections/types.ts";
import type { SqlClientFactory, SqlResult, SqlTransaction } from "./types.ts";

type TlsOption = "disable" | "require" | "verify-full" | { ca: string };

function tlsOption(config: ConnectionConfig): TlsOption {
  switch (config.tls.mode) {
    case "off":
      return "disable";
    case "require":
      return "require";
    case "verify":
      return config.tls.ca === null ? "verify-full" : { ca: config.tls.ca };
  }
}

/**
 * Bun's MySQL client selects the `mysql` database when given none, which non-root users
 * usually can't open; every user can open information_schema.
 */
function databaseOption(config: ConnectionConfig, database: string | null): string | null {
  if (database !== null) return database;
  return config.engine === "postgres" ? null : "information_schema";
}

/** Connection options shared by every client Dpilot opens; `max` sizes the pool. */
export function sqlOptions(
  config: ConnectionConfig,
  database: string | null,
  max: number,
): SQL.Options {
  const selected = databaseOption(config, database);
  return {
    adapter: config.engine,
    hostname: config.host,
    port: config.port,
    username: config.username,
    password: config.password ?? "",
    ...(selected === null ? {} : { database: selected }),
    tls: tlsOption(config),
    // Without TLS, MySQL 8's caching_sha2_password needs the server's RSA key to finish
    // authenticating any user whose password it hasn't cached yet.
    allowPublicKeyRetrieval: config.tls.mode === "off",
    max,
    idleTimeout: 60,
    connectionTimeout: 10,
    bigint: true,
  };
}

/** Small pools: the explorer runs a handful of catalog queries at a time. */
export const bunSqlFactory: SqlClientFactory = (config, database) => {
  const sql = new SQL(sqlOptions(config, database, 4));
  return {
    ...statements(sql),
    async transaction(fn) {
      return sql.begin(async (tx) => fn(statements(tx)));
    },
    async close() {
      await sql.close();
    },
  };
};

interface Runner {
  unsafe(text: string, params?: unknown[]): unknown;
}

interface ValuesResult {
  columns?: readonly { name: string }[];
  command?: string | null;
  affectedRows?: number | null;
}

/** Maps the result of `.values()` to a SqlResult. */
export function toSqlResult(result: unknown): SqlResult {
  const meta: ValuesResult = (
    typeof result === "object" && result !== null ? result : {}
  ) as ValuesResult;
  return {
    columns: (meta.columns ?? []).map((column) => column.name),
    rows: Array.isArray(result) ? (result as unknown[][]) : [],
    command: meta.command ?? null,
    affected: typeof meta.affectedRows === "number" ? meta.affectedRows : null,
  };
}

/**
 * Maps the result of `.values()` to every result set of the statement. A `CALL` that returns
 * result sets comes back as an array of per-set arrays (each carrying its own `columns`) with
 * no `columns` on the outer array; everything else is a single result. The empty OK packet
 * that trails a `CALL`'s result sets is dropped.
 */
export function toSqlResults(result: unknown): SqlResult[] {
  const multi = Array.isArray(result) && (result as { columns?: unknown }).columns === undefined;
  if (!multi) return [toSqlResult(result)];
  const sets = (result as unknown[]).map(toSqlResult);
  const last = sets[sets.length - 1];
  if (sets.length > 1 && last !== undefined && last.columns.length === 0) sets.pop();
  return sets.length === 0 ? [toSqlResult(undefined)] : sets;
}

function statements(runner: Runner): SqlTransaction {
  return {
    async query(text, params = []) {
      const rows: unknown = await runner.unsafe(text, [...params]);
      return Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
    },
    async execute(text, params = []) {
      const query = runner.unsafe(text, [...params]) as { values(): Promise<unknown> };
      return toSqlResult(await query.values());
    },
  };
}
