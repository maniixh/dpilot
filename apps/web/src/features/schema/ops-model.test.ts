import { describe, expect, test } from "bun:test";
import {
  confirmNameMatches,
  createDatabaseOp,
  schemaOpRedirect,
  scriptOf,
  tableOpRedirect,
} from "./ops-model.ts";

describe("tableOpRedirect", () => {
  const open = { kind: "table", target: "c.1", db: "d", schema: "sales", table: "t" } as const;
  const where = { target: "c.1", db: "d", ref: { schema: "sales", table: "t" } };
  const rename = { kind: "rename", to: "u" } as const;

  test("follows the open table through a rename or drop", () => {
    expect(tableOpRedirect(open, "?tab=ddl", rename, where)).toBe(
      "/c/c.1/db/d/schema/sales/table/u?tab=ddl",
    );
    expect(tableOpRedirect(open, "", { kind: "drop" }, where)).toBe("/c/c.1/db/d");
  });

  test("stays put when another table, db, target or page is open", () => {
    expect(tableOpRedirect({ ...open, table: "other" }, "", rename, where)).toBeNull();
    expect(tableOpRedirect({ ...open, schema: "x" }, "", { kind: "drop" }, where)).toBeNull();
    expect(tableOpRedirect({ ...open, db: "x" }, "", rename, where)).toBeNull();
    expect(tableOpRedirect({ ...open, target: "c.2" }, "", rename, where)).toBeNull();
    expect(
      tableOpRedirect({ kind: "database", target: "c.1", db: "d" }, "", rename, where),
    ).toBeNull();
    expect(tableOpRedirect(null, "", rename, where)).toBeNull();
  });

  test("a truncate never navigates", () => {
    expect(tableOpRedirect(open, "", { kind: "truncate" }, where)).toBeNull();
  });
});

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

  test("follows a view or routine through a rename and leaves it on a drop", () => {
    const rename = { kind: "rename", name: "sales", to: "shop" } as const;
    const drop = { kind: "drop", name: "sales", confirmName: "sales" } as const;
    const view = {
      kind: "view",
      target: "c.1",
      db: "d",
      schema: "sales",
      name: "my view",
    } as const;
    expect(schemaOpRedirect(view, "?tab=definition", rename, where)).toBe(
      "/c/c.1/db/d/schema/shop/view/my%20view?tab=definition",
    );
    expect(schemaOpRedirect(view, "", drop, where)).toBe("/c/c.1/db/d");
    const ref = { schema: "sales", kind: "function", name: "f", args: "integer, text" } as const;
    const routine = { kind: "routine", target: "c.1", db: "d", ref } as const;
    const search = "?args=integer%2C%20text&tab=definition";
    expect(schemaOpRedirect(routine, search, rename, where)).toBe(
      "/c/c.1/db/d/schema/shop/routine/function/f?args=integer%2C%20text&tab=definition",
    );
    expect(schemaOpRedirect(routine, "", drop, where)).toBe("/c/c.1/db/d");
    const other = { ...routine, ref: { ...ref, schema: "other" } };
    expect(schemaOpRedirect(other, "", drop, where)).toBeNull();
    expect(schemaOpRedirect({ ...view, schema: "other" }, "", rename, where)).toBeNull();
  });

  test("follows the diagram, print and definition editors through a rename or drop", () => {
    const rename = { kind: "rename", name: "sales", to: "shop" } as const;
    const drop = { kind: "drop", name: "sales", confirmName: "sales" } as const;
    const scope = { target: "c.1", db: "d", schema: "sales" } as const;
    const erd = { kind: "erd", ...scope } as const;
    const print = { kind: "print", ...scope } as const;
    const created = { kind: "definition-new", ...scope, definitionKind: "view" } as const;
    const edited = {
      kind: "definition-edit",
      ...scope,
      definitionKind: "function",
      name: "f",
      args: "integer, text",
    } as const;
    expect(schemaOpRedirect(erd, "", rename, where)).toBe("/c/c.1/db/d/schema/shop/erd");
    expect(schemaOpRedirect(print, "", rename, where)).toBe("/c/c.1/db/d/schema/shop/print");
    expect(schemaOpRedirect(created, "", rename, where)).toBe(
      "/c/c.1/db/d/schema/shop/definition/new/view",
    );
    expect(schemaOpRedirect(edited, "?args=integer%2C%20text", rename, where)).toBe(
      "/c/c.1/db/d/schema/shop/definition/edit/function/f?args=integer%2C%20text",
    );
    for (const path of [erd, print, created, edited]) {
      expect(schemaOpRedirect(path, "", drop, where)).toBe("/c/c.1/db/d");
      const elsewhere = { ...path, schema: "other" };
      expect(schemaOpRedirect(elsewhere, "", rename, where)).toBeNull();
      expect(schemaOpRedirect(elsewhere, "", drop, where)).toBeNull();
      expect(schemaOpRedirect({ ...path, db: "x" }, "", drop, where)).toBeNull();
    }
    // A MySQL page has no schema, so a schema op never moves it.
    expect(schemaOpRedirect({ ...erd, schema: null }, "", drop, where)).toBeNull();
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
