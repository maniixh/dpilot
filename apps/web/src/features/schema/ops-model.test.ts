import { describe, expect, test } from "bun:test";
import { confirmNameMatches, createDatabaseOp, scriptOf } from "./ops-model.ts";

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
