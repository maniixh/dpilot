import { describe, expect, test } from "bun:test";
import type { TableDesign } from "@dpilot/shared";
import { schemaFeatures } from "./features.ts";
import { hexLiteral, quoteLiteral } from "./literals.ts";
import { parseType, TYPE_NAMES } from "./type-grammar.ts";
import { designVersion } from "./version.ts";

const NO_USER_TYPES: ReadonlySet<string> = new Set();

describe("quoteLiteral", () => {
  test("quotes literals for both MySQL modes and Postgres", () => {
    const text = "it's \\ ok";
    expect(quoteLiteral({ dialect: "mysql", backslashEscapes: true }, text)).toBe(
      "'it''s \\\\ ok'",
    );
    expect(quoteLiteral({ dialect: "mysql", backslashEscapes: false }, text)).toBe("'it''s \\ ok'");
    expect(quoteLiteral({ dialect: "postgres", standardStrings: true }, text)).toBe(
      "'it''s \\ ok'",
    );
    expect(quoteLiteral({ dialect: "postgres", standardStrings: false }, text)).toBe(
      "E'it''s \\\\ ok'",
    );
  });

  test("writes hex literals per dialect", () => {
    const bytes = new Uint8Array([0, 255, 16]);
    expect(hexLiteral("mysql", bytes)).toBe("X'00ff10'");
    expect(hexLiteral("postgres", bytes)).toBe("'\\x00ff10'::bytea");
  });
});

describe("parseType", () => {
  test("accepts valid types and canonicalises them", () => {
    const accepted: [Parameters<typeof parseType>[0], string, string][] = [
      ["mysql", "varchar(255)", "varchar(255)"],
      ["mysql", "DECIMAL(10, 2) UNSIGNED", "decimal(10,2) unsigned"],
      ["mysql", "enum('a','b''c')", "enum('a','b''c')"],
      ["mysql", "varchar(10) character set utf8mb4", "varchar(10) character set utf8mb4"],
      ["postgres", "int[]", "int[]"],
      ["postgres", "timestamp(3) with time zone", "timestamp(3) with time zone"],
      ["postgres", "character varying(20)", "character varying(20)"],
      ["postgres", "double precision", "double precision"],
      ["postgres", "bit varying(8)", "bit varying(8)"],
      ["postgres", "mood", "mood"],
    ];
    for (const [dialect, text, canonical] of accepted) {
      expect(parseType(dialect, text, new Set(["mood"]))).toEqual({ ok: true, canonical });
    }
  });

  test("rejects injection, stray modifiers, truncation and unknown types", () => {
    const rejected = ["int; drop table t", "varchar(255) default 1", "foo(", "mood2", "varchar(1"];
    for (const text of rejected) {
      expect(parseType("postgres", text, new Set(["mood"])).ok).toBe(false);
      expect(parseType("mysql", text, NO_USER_TYPES).ok).toBe(false);
    }
    expect(parseType("mysql", "enum(1)", NO_USER_TYPES).ok).toBe(false);
    expect(parseType("mysql", "text unsigned", NO_USER_TYPES).ok).toBe(false);
    expect(parseType("postgres", "int with time zone", NO_USER_TYPES).ok).toBe(false);
  });

  test("quoted value lists are MySQL-only, even for user types named enum or set", () => {
    const userTypes = new Set(["enum", "set"]);
    const injection = String.raw`enum('a\', '; DROP TABLE users; --')`;
    expect(parseType("postgres", injection, userTypes).ok).toBe(false);
    expect(parseType("postgres", "set('a')", userTypes).ok).toBe(false);
    expect(parseType("postgres", "enum", userTypes)).toEqual({ ok: true, canonical: "enum" });
  });

  test("lists type names per dialect", () => {
    expect(TYPE_NAMES.mysql).toContain("bigint");
    expect(TYPE_NAMES.postgres).toContain("jsonb");
  });
});

function design(comment: string): Omit<TableDesign, "version" | "triggers"> {
  return {
    ref: { schema: null, table: "t" },
    comment,
    options: { engine: null, collation: null, autoIncrement: null },
    columns: [],
    primaryKey: null,
    indexes: [],
    checks: [],
    foreignKeys: [],
    incomingForeignKeys: [],
  };
}

describe("designVersion", () => {
  test("ignores key order and tracks content", async () => {
    const a = design("x");
    const reordered = Object.fromEntries(Object.entries(a).reverse()) as typeof a;
    expect(await designVersion(a)).toBe(await designVersion(reordered));
    expect(await designVersion(a)).not.toBe(await designVersion(design("y")));
    expect(await designVersion(a)).toMatch(/^[0-9a-f]{64}$/);
  });

  test("ignores the live auto-increment counter but tracks the other options", async () => {
    const counter = (autoIncrement: string | null) => ({
      ...design("x"),
      options: { engine: "InnoDB", collation: null, autoIncrement },
    });
    expect(await designVersion(counter("5"))).toBe(await designVersion(counter("9")));
    expect(await designVersion(counter(null))).toBe(await designVersion(counter("9")));
    const other = { ...counter("5"), options: { ...counter("5").options, engine: "MyISAM" } };
    expect(await designVersion(other)).not.toBe(await designVersion(counter("5")));
  });
});

describe("schemaFeatures", () => {
  test("gates features by engine and version", () => {
    expect(schemaFeatures("mariadb", "10.4.32").renameColumn).toBe(false);
    expect(schemaFeatures("mariadb", "11.8.2-MariaDB-ubu2404").renameColumn).toBe(true);
    expect(schemaFeatures("mariadb", "5.5.5-10.4.32-MariaDB").renameColumn).toBe(false);
    expect(schemaFeatures("postgres", "17.2").virtualGenerated).toBe(false);
    expect(schemaFeatures("postgres", "18.1 (Debian 18.1-1.pgdg13+1)")).toEqual({
      columnPosition: false,
      checks: true,
      renameColumn: true,
      virtualGenerated: true,
      nullsNotDistinct: true,
      dropDatabaseForce: true,
    });
    expect(schemaFeatures("postgres", "14.5").nullsNotDistinct).toBe(false);
    expect(schemaFeatures("mysql", "8.0.15").checks).toBe(false);
    expect(schemaFeatures("mysql", "8.0.16").checks).toBe(true);
    expect(schemaFeatures("mysql", "5.7.44").renameColumn).toBe(false);
    expect(schemaFeatures("mysql", "8.4.3").columnPosition).toBe(true);
  });
});
