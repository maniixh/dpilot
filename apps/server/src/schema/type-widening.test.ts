import { expect, test } from "bun:test";
import type { Dialect } from "@dpilot/shared";
import { isLosslessWidening } from "./type-widening.ts";

function widens(dialect: Dialect, from: string, to: string): boolean {
  return isLosslessWidening(dialect, from, to);
}

test("a longer or equal character or binary length is lossless", () => {
  expect(widens("mysql", "varchar(100)", "varchar(200)")).toBe(true);
  expect(widens("mysql", "VARCHAR(100)", "varchar(100)")).toBe(true);
  expect(widens("mysql", "char(4)", "char(8)")).toBe(true);
  expect(widens("mysql", "varbinary(10)", "varbinary(20)")).toBe(true);
  expect(widens("mysql", "binary(10)", "binary(20)")).toBe(true);
  expect(widens("postgres", "character varying(10)", "varchar(20)")).toBe(true);
  expect(widens("postgres", "character(5)", "bpchar(6)")).toBe(true);
  expect(widens("postgres", "varchar(10)", "varchar")).toBe(true);
});

test("shorter lengths, other families and changed modifiers are not lossless", () => {
  expect(widens("mysql", "varchar(200)", "varchar(100)")).toBe(false);
  expect(widens("mysql", "varchar(100)", "char(200)")).toBe(false);
  expect(widens("mysql", "varchar(100)", "text")).toBe(false);
  expect(widens("mysql", "varchar(100)", "varchar(200) character set latin1")).toBe(false);
  expect(widens("postgres", "varchar", "varchar(20)")).toBe(false);
  expect(widens("postgres", "character varying(10)", "character(20)")).toBe(false);
});

test("numeric precision may grow without losing integer digits", () => {
  expect(widens("mysql", "decimal(10,2)", "decimal(12,2)")).toBe(true);
  expect(widens("mysql", "decimal(10,2)", "decimal(12,4)")).toBe(true);
  expect(widens("postgres", "numeric(10,2)", "numeric(10,2)")).toBe(true);
  expect(widens("mysql", "decimal(10,2)", "decimal(12,5)")).toBe(false);
  expect(widens("mysql", "decimal(10,2)", "decimal(10,4)")).toBe(false);
  expect(widens("mysql", "decimal(10,2)", "decimal(8,2)")).toBe(false);
  expect(widens("mysql", "decimal(10,2)", "decimal(12,1)")).toBe(false);
  expect(widens("postgres", "numeric", "numeric(10,2)")).toBe(false);
  expect(widens("mysql", "decimal(10,2)", "float")).toBe(false);
});

test("MySQL integers widen along their ladder with the same signedness", () => {
  expect(widens("mysql", "int", "bigint")).toBe(true);
  expect(widens("mysql", "tinyint", "smallint")).toBe(true);
  expect(widens("mysql", "smallint", "mediumint")).toBe(true);
  expect(widens("mysql", "int unsigned", "bigint unsigned")).toBe(true);
  expect(widens("mysql", "int unsigned", "bigint")).toBe(true);
  expect(widens("mysql", "integer", "bigint")).toBe(true);
  expect(widens("mysql", "int(11)", "bigint(20)")).toBe(true);
  expect(widens("mysql", "bigint", "int")).toBe(false);
  expect(widens("mysql", "int unsigned", "int")).toBe(false);
  expect(widens("mysql", "int", "int unsigned")).toBe(false);
  expect(widens("mysql", "int", "bigint unsigned")).toBe(false);
  expect(widens("mysql", "int", "varchar(20)")).toBe(false);
});

test("Postgres integers widen along smallint < integer < bigint", () => {
  expect(widens("postgres", "smallint", "integer")).toBe(true);
  expect(widens("postgres", "int4", "int8")).toBe(true);
  expect(widens("postgres", "int", "bigint")).toBe(true);
  expect(widens("postgres", "bigint", "integer")).toBe(false);
  expect(widens("postgres", "integer", "numeric(10,0)")).toBe(false);
});

test("unparsable types are never lossless", () => {
  expect(widens("mysql", "nope", "varchar(20)")).toBe(false);
  expect(widens("postgres", "citext", "citext")).toBe(false);
});
