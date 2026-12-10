import { expect, test } from "bun:test";
import { buildTableOp } from "./table-ops.ts";

const mysqlRef = { schema: null, table: "orders" };
const pgRef = { schema: "shop", table: "orders" };

test("truncate and drop are destructive; rename is not", () => {
  expect(buildTableOp("mysql", mysqlRef, { kind: "rename", to: "sales" })).toMatchObject({
    statements: ["RENAME TABLE `orders` TO `sales`"],
    destructive: false,
  });
  expect(buildTableOp("mysql", mysqlRef, { kind: "truncate" })).toMatchObject({
    statements: ["TRUNCATE TABLE `orders`"],
    destructive: true,
  });
  expect(buildTableOp("mysql", mysqlRef, { kind: "drop" })).toMatchObject({
    statements: ["DROP TABLE `orders`"],
    destructive: true,
  });
});

test("Postgres statements keep the schema and never cascade", () => {
  expect(buildTableOp("postgres", pgRef, { kind: "rename", to: "sales" }).statements).toEqual([
    'ALTER TABLE "shop"."orders" RENAME TO "sales"',
  ]);
  expect(buildTableOp("postgres", pgRef, { kind: "truncate" }).statements).toEqual([
    'TRUNCATE TABLE "shop"."orders"',
  ]);
  expect(buildTableOp("postgres", pgRef, { kind: "drop" }).statements).toEqual([
    'DROP TABLE "shop"."orders"',
  ]);
});

test("rejects renames to the same or an over-long name", () => {
  expect(() => buildTableOp("mysql", mysqlRef, { kind: "rename", to: "orders" })).toThrow(
    "different",
  );
  expect(() => buildTableOp("mysql", mysqlRef, { kind: "rename", to: "x".repeat(65) })).toThrow(
    "too long",
  );
});
