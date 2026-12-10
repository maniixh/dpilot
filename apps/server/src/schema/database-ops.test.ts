import { expect, test } from "bun:test";
import type { DatabaseOp } from "@dpilot/shared";
import { buildDatabaseOp, buildSchemaOp } from "./database-ops.ts";
import type { LiteralMode } from "./literals.ts";

const mysqlLiteral: LiteralMode = { dialect: "mysql", backslashEscapes: true };
const pgLiteral: LiteralMode = { dialect: "postgres", standardStrings: true };
const context = { current: "app", forceSupported: true };

const create = (extra: Partial<Extract<DatabaseOp, { kind: "create" }>> = {}): DatabaseOp => ({
  kind: "create",
  name: "shop",
  charset: null,
  collation: null,
  encoding: null,
  locale: null,
  ...extra,
});
const drop = (name: string, extra: Partial<Extract<DatabaseOp, { kind: "drop" }>> = {}) =>
  ({ kind: "drop", name, confirmName: name, force: false, ...extra }) satisfies DatabaseOp;

test("creates a MySQL database with charset and collation", () => {
  const preview = buildDatabaseOp(
    "mysql",
    create({ charset: "utf8mb4", collation: "utf8mb4_unicode_ci" }),
    mysqlLiteral,
    context,
  );
  expect(preview.statements).toEqual([
    "CREATE DATABASE `shop` CHARACTER SET 'utf8mb4' COLLATE 'utf8mb4_unicode_ci'",
  ]);
  expect(preview.destructive).toBe(false);
});

test("creates a Postgres database from template0 with encoding and locale", () => {
  const preview = buildDatabaseOp(
    "postgres",
    create({ encoding: "UTF8", locale: "en_US.utf8" }),
    pgLiteral,
    context,
  );
  expect(preview.statements).toEqual([
    `CREATE DATABASE "shop" TEMPLATE template0 ENCODING 'UTF8' ` +
      `LC_COLLATE 'en_US.utf8' LC_CTYPE 'en_US.utf8'`,
  ]);
  expect(buildDatabaseOp("postgres", create(), pgLiteral, context).statements).toEqual([
    `CREATE DATABASE "shop" TEMPLATE template0`,
  ]);
});

test("escapes quotes in names and option values", () => {
  const preview = buildDatabaseOp(
    "mysql",
    create({ name: "a`b", charset: "x'y" }),
    mysqlLiteral,
    context,
  );
  expect(preview.statements[0]).toBe("CREATE DATABASE `a``b` CHARACTER SET 'x''y'");
});

test("alters a MySQL database default and renames a Postgres one", () => {
  const alter = buildDatabaseOp(
    "mysql",
    { kind: "alter", name: "shop", charset: "latin1", collation: null },
    mysqlLiteral,
    context,
  );
  expect(alter.statements).toEqual(["ALTER DATABASE `shop` CHARACTER SET 'latin1'"]);
  const rename = buildDatabaseOp(
    "postgres",
    { kind: "rename", name: "shop", to: "store" },
    pgLiteral,
    context,
  );
  expect(rename.statements).toEqual([`ALTER DATABASE "shop" RENAME TO "store"`]);
  expect(() =>
    buildDatabaseOp(
      "postgres",
      { kind: "alter", name: "shop", charset: "a", collation: null },
      pgLiteral,
      context,
    ),
  ).toThrow(expect.objectContaining({ code: "unsupported" }));
  expect(() =>
    buildDatabaseOp("mysql", { kind: "rename", name: "shop", to: "store" }, mysqlLiteral, context),
  ).toThrow(expect.objectContaining({ code: "unsupported" }));
});

test("refuses to drop the connection's own database and template databases", () => {
  const refuse = (name: string, current: string | null = "app") =>
    expect(() =>
      buildDatabaseOp("postgres", drop(name), pgLiteral, { ...context, current }),
    ).toThrow(expect.objectContaining({ code: "invalid_request" }));
  refuse("app");
  refuse("postgres");
  refuse("template0");
  refuse("template1");
  refuse("shop", "shop");
  expect(() => buildDatabaseOp("mysql", drop("app"), mysqlLiteral, context)).toThrow(
    expect.objectContaining({ code: "invalid_request" }),
  );
  expect(() => buildDatabaseOp("mysql", drop("mysql"), mysqlLiteral, context)).toThrow(
    expect.objectContaining({ code: "invalid_request" }),
  );
  expect(buildDatabaseOp("mysql", drop("postgres"), mysqlLiteral, context).statements).toEqual([
    "DROP DATABASE `postgres`",
  ]);
});

test("drop requires confirmName to match", () => {
  expect(() =>
    buildDatabaseOp("mysql", drop("shop", { confirmName: "Shop" }), mysqlLiteral, context),
  ).toThrow(expect.objectContaining({ code: "invalid_request" }));
  const preview = buildDatabaseOp("mysql", drop("shop"), mysqlLiteral, context);
  expect(preview.destructive).toBe(true);
  expect(() => buildSchemaOp({ kind: "drop", name: "sales", confirmName: "other" })).toThrow(
    expect.objectContaining({ code: "invalid_request" }),
  );
});

test("drop with force uses WITH (FORCE) only when the feature is on", () => {
  const forced = drop("shop", { force: true });
  expect(buildDatabaseOp("postgres", forced, pgLiteral, context).statements).toEqual([
    `DROP DATABASE "shop" WITH (FORCE)`,
  ]);
  const off = buildDatabaseOp("postgres", forced, pgLiteral, {
    ...context,
    forceSupported: false,
  });
  expect(off.statements).toEqual([`DROP DATABASE "shop"`]);
  expect(off.warnings.join(" ")).toContain("13");
  expect(buildDatabaseOp("postgres", drop("shop"), pgLiteral, context).statements).toEqual([
    `DROP DATABASE "shop"`,
  ]);
  expect(buildDatabaseOp("mysql", forced, mysqlLiteral, context).statements).toEqual([
    "DROP DATABASE `shop`",
  ]);
});

test("builds schema create, rename and drop without cascading", () => {
  expect(buildSchemaOp({ kind: "create", name: "sales" }).statements).toEqual([
    `CREATE SCHEMA "sales"`,
  ]);
  expect(buildSchemaOp({ kind: "rename", name: "sales", to: "biz" }).statements).toEqual([
    `ALTER SCHEMA "sales" RENAME TO "biz"`,
  ]);
  const dropped = buildSchemaOp({ kind: "drop", name: "sales", confirmName: "sales" });
  expect(dropped.statements).toEqual([`DROP SCHEMA "sales"`]);
  expect(dropped.destructive).toBe(true);
  expect(() =>
    buildSchemaOp({ kind: "drop", name: "pg_catalog", confirmName: "pg_catalog" }),
  ).toThrow(expect.objectContaining({ code: "invalid_request" }));
});

test("MySQL protection compares names case-insensitively; Postgres stays exact", () => {
  for (const op of [
    drop("APP"),
    { kind: "alter", name: "App", charset: "latin1", collation: null },
  ] satisfies DatabaseOp[]) {
    expect(() => buildDatabaseOp("mysql", op, mysqlLiteral, context)).toThrow(
      expect.objectContaining({ code: "invalid_request" }),
    );
  }
  expect(() => buildDatabaseOp("mysql", drop("MySQL"), mysqlLiteral, context)).toThrow(
    expect.objectContaining({ code: "invalid_request" }),
  );
  expect(buildDatabaseOp("postgres", drop("APP"), pgLiteral, context).statements).toEqual([
    `DROP DATABASE "APP"`,
  ]);
});
