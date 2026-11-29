import { describe, expect, test } from "bun:test";
import { confirmNameMatches, createDatabaseOp, schemaOpRedirect, scriptOf } from "./ops-model.ts";

describe("schemaOpRedirect", () => {
  const inside = { kind: "table", target: "c.1", db: "d", schema: "sales", table: "t" } as const;
  const where = { target: "c.1", db: "d" };

  test("leaves a drop of the open table's schema for the database page", () => {
    const op = { kind: "drop", name: "sales", confirmName: "sales" } as const;
    expect(schemaOpRedirect(inside, "?tab=structure", op, where)).toBe("/c/c.1/db/d");
  });

  test("follows a rename with the same table and tab under the new schema", () => {
    const op = { kind: "rename", name: "sales", to: "shop" } as const;
    expect(schemaOpRedirect(inside, "?tab=structure", op, where)).toBe(
      "/c/c.1/db/d/schema/shop/table/t?tab=structure",
    );
    const adding = { kind: "new-table", target: "c.1", db: "d", schema: "sales" } as const;
    expect(schemaOpRedirect(adding, "", op, where)).toBe("/c/c.1/db/d/schema/shop/new-table");
  });

  test("stays put for other schemas, databases, create and non-table pages", () => {
    const drop = { kind: "drop", name: "other", confirmName: "other" } as const;
    expect(schemaOpRedirect(inside, "", drop, where)).toBeNull();
    expect(
      schemaOpRedirect({ ...inside, db: "x" }, "", { ...drop, name: "sales" }, where),
    ).toBeNull();
    expect(schemaOpRedirect(inside, "", { kind: "create", name: "sales" }, where)).toBeNull();
    expect(schemaOpRedirect(null, "", { ...drop, name: "sales" }, where)).toBeNull();
  });
});

describe("confirmNameMatches", () => {
  test("needs the exact name, case and spaces included", () => {
    expect(confirmNameMatches("shop", "shop")).toBe(true);
    expect(confirmNameMatches("Shop", "shop")).toBe(false);
    expect(confirmNameMatches("shop ", "shop")).toBe(false);
    expect(confirmNameMatches("", "")).toBe(false);
  });
});

describe("createDatabaseOp", () => {
  test("maps blank choices to null and keeps only the engine's fields", () => {
    const form = {
      name: " shop ",
      charset: "utf8mb4",
      collation: "",
      encoding: "UTF8",
      locale: "",
    };
    expect(createDatabaseOp("mysql", form)).toEqual({
      kind: "create",
      name: "shop",
      charset: "utf8mb4",
      collation: null,
      encoding: null,
      locale: null,
    });
    expect(createDatabaseOp("postgres", { ...form, locale: "en_US.utf8" })).toEqual({
      kind: "create",
      name: "shop",
      charset: null,
      collation: null,
      encoding: "UTF8",
      locale: "en_US.utf8",
    });
  });
});

describe("scriptOf", () => {
  test("ends every statement with a semicolon and separates them by a blank line", () => {
    expect(scriptOf(["A", "B"])).toBe("A;\n\nB;");
  });
});
