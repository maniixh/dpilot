/**
 * Spike: does Bun.SQL expose every result set of a MySQL/MariaDB `CALL`?
 *
 * Usage: bun apps/server/scripts/spike-call-results.ts <port> <password>
 * against a throwaway server on 127.0.0.1 (root user).
 */
import { SQL } from "bun";

const [portArg, password] = process.argv.slice(2);
if (portArg === undefined || password === undefined) {
  throw new Error("usage: spike-call-results.ts <port> <password>");
}

const admin = new SQL({
  adapter: "mysql",
  hostname: "127.0.0.1",
  port: Number(portArg),
  username: "root",
  password,
  database: "mysql",
  max: 1,
  tls: "disable",
  allowPublicKeyRetrieval: true,
  bigint: true,
});

function describe(label: string, value: unknown): void {
  const meta = value as { columns?: unknown; command?: unknown; count?: unknown };
  console.log(
    `${label}: isArray=${Array.isArray(value)} length=${(value as unknown[]).length}`,
    JSON.stringify(value, (_, v) => (typeof v === "bigint" ? `${v}n` : v)),
    "columns=",
    JSON.stringify(meta.columns),
    "command=",
    meta.command,
    "count=",
    meta.count,
  );
}

try {
  await admin.unsafe("CREATE DATABASE IF NOT EXISTS spike");
  await admin.unsafe("USE spike");
  await admin.unsafe("DROP PROCEDURE IF EXISTS p");
  await admin.unsafe(
    "CREATE PROCEDURE p(OUT o INT) BEGIN SELECT 1 AS a; SELECT 2 AS b, 3 AS c; SET o = 42; END",
  );
  const reserved = await admin.reserve();
  const call = reserved.unsafe("CALL p(@o)");
  describe(".values()", await call.values());
  try {
    describe(".raw()", await reserved.unsafe("CALL p(@o)").raw());
  } catch (error) {
    console.log(".raw() failed:", String(error));
  }
  describe("SELECT @o", await reserved.unsafe("SELECT @o").values());
  describe("afterwards", await reserved.unsafe("SELECT 7 AS still_usable").values());
  reserved.release();
} finally {
  await admin.close();
}
