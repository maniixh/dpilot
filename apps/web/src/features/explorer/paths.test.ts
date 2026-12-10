import { describe, expect, test } from "bun:test";
import {
  databaseHref,
  editDefinitionHref,
  editorHref,
  erdHref,
  newDefinitionHref,
  newTableHref,
  parseExplorerPath,
  parseRoutineTab,
  parseTableTab,
  parseViewTab,
  printHref,
  routineHref,
  tableHref,
  targetHref,
  viewHref,
} from "./paths.ts";

describe("explorer paths", () => {
  test("newTableHref round-trips with and without a schema", () => {
    expect(parseExplorerPath(newTableHref("s.app", "my db", null))).toEqual({
      kind: "new-table",
      target: "s.app",
      db: "my db",
      schema: null,
    });
    expect(parseExplorerPath(newTableHref("s.app", "shop", "a/b"))).toEqual({
      kind: "new-table",
      target: "s.app",
      db: "shop",
      schema: "a/b",
    });
    expect(parseExplorerPath("/c/s.app/db/shop/table/new-table")).toMatchObject({ kind: "table" });
  });

  test("a target path gives the target", () => {
    expect(parseExplorerPath("/c/s.app")).toEqual({ kind: "target", target: "s.app" });
  });

  test("a database path gives the target and database", () => {
    expect(parseExplorerPath("/c/s.app/db/shop")).toEqual({
      kind: "database",
      target: "s.app",
      db: "shop",
    });
  });

  test("database names with slashes, percent signs and spaces round-trip", () => {
    for (const db of ["a/b", "100%", "a%2Fb", "my db", "naïve#1?"]) {
      expect(parseExplorerPath(databaseHref("s.app", db))).toEqual({
        kind: "database",
        target: "s.app",
        db,
      });
    }
  });

  test("target hrefs round-trip", () => {
    expect(parseExplorerPath(targetHref("c.0b5f0a52-6a7e-4c64-9d39-0d7f5c3c1a11"))).toEqual({
      kind: "target",
      target: "c.0b5f0a52-6a7e-4c64-9d39-0d7f5c3c1a11",
    });
  });

  test("tableHref round-trips names with slashes and quotes", () => {
    expect(parseExplorerPath(tableHref("c.x", "a/b", 's"1', "t%20 ü"))).toEqual({
      kind: "table",
      target: "c.x",
      db: "a/b",
      schema: 's"1',
      table: "t%20 ü",
    });
  });

  test("tableHref without a schema", () => {
    const href = tableHref("s.app", "shop", null, "orders");
    expect(href).toBe("/c/s.app/db/shop/table/orders");
    expect(parseExplorerPath(href)).toEqual({
      kind: "table",
      target: "s.app",
      db: "shop",
      schema: null,
      table: "orders",
    });
  });

  test("tableHref adds ?tab= for tabs other than Data", () => {
    expect(tableHref("s.app", "shop", "public", "orders", "ddl")).toBe(
      "/c/s.app/db/shop/schema/public/table/orders?tab=ddl",
    );
    expect(tableHref("s.app", "shop", null, "orders", "data")).toBe(
      "/c/s.app/db/shop/table/orders",
    );
    expect(parseTableTab("?tab=structure")).toBe("structure");
    expect(parseTableTab("?tab=foreign-keys")).toBe("foreign-keys");
    expect(parseTableTab("?tab=triggers")).toBe("triggers");
    expect(tableHref("s.app", "shop", null, "orders", "indexes")).toBe(
      "/c/s.app/db/shop/table/orders?tab=indexes",
    );
    expect(parseTableTab("tab=nope")).toBe("data");
    expect(parseTableTab("")).toBe("data");
  });

  test("editorHref with and without db", () => {
    expect(parseExplorerPath(editorHref("s.app", null))).toEqual({
      kind: "editor",
      target: "s.app",
      db: null,
    });
    expect(parseExplorerPath(editorHref("s.app", "my/db"))).toEqual({
      kind: "editor",
      target: "s.app",
      db: "my/db",
    });
  });

  test("round-trips view and routine paths with awkward names", () => {
    for (const name of ["a/b", "100%", "my view", "x.y", "it's"]) {
      for (const schema of [null, "a/b", "it's"]) {
        expect(parseExplorerPath(viewHref("s.app", "100%", schema, name))).toEqual({
          kind: "view",
          target: "s.app",
          db: "100%",
          schema,
          name,
        });
        for (const args of [null, "", "integer, text"]) {
          const ref = { schema, kind: "function" as const, name, args };
          expect(parseExplorerPath(routineHref("s.app", "my db", schema, ref, "run"))).toEqual({
            kind: "routine",
            target: "s.app",
            db: "my db",
            ref,
          });
        }
      }
    }
    const procedure = { schema: null, kind: "procedure" as const, name: "p", args: null };
    expect(parseExplorerPath(routineHref("s.app", "shop", null, procedure))).toEqual({
      kind: "routine",
      target: "s.app",
      db: "shop",
      ref: procedure,
    });
  });

  test("view and routine hrefs carry their tab and args in the search", () => {
    expect(viewHref("s.app", "shop", null, "v")).toBe("/c/s.app/db/shop/view/v");
    expect(viewHref("s.app", "shop", "public", "v", "definition")).toBe(
      "/c/s.app/db/shop/schema/public/view/v?tab=definition",
    );
    const ref = { schema: "public", kind: "function" as const, name: "f", args: "integer, text" };
    expect(routineHref("s.app", "shop", "public", ref)).toBe(
      "/c/s.app/db/shop/schema/public/routine/function/f?args=integer%2C%20text",
    );
    expect(routineHref("s.app", "shop", "public", { ...ref, args: "" }, "definition")).toBe(
      "/c/s.app/db/shop/schema/public/routine/function/f?args=&tab=definition",
    );
    expect(parseViewTab("?tab=columns")).toBe("columns");
    expect(parseViewTab("?tab=dependencies")).toBe("dependencies");
    expect(parseViewTab("?tab=ddl")).toBe("data");
    expect(parseRoutineTab("?args=&tab=run")).toBe("run");
    expect(parseRoutineTab("?tab=definition")).toBe("definition");
    expect(parseRoutineTab("")).toBe("details");
    expect(parseExplorerPath("/c/s.app/db/shop/routine/trigger/f")).toBeNull();
    expect(parseExplorerPath("/c/s.app/db/shop/routine/function/")).toBeNull();
    expect(parseExplorerPath("/c/s.app/db/shop/view/%E0%A4%A")).toBeNull();
  });

  test("parses definition paths", () => {
    expect(newDefinitionHref("s.app", "shop", "public", "materialized_view")).toBe(
      "/c/s.app/db/shop/schema/public/definition/new/materialized_view",
    );
    expect(parseExplorerPath(newDefinitionHref("s.app", "my db", null, "view"))).toEqual({
      kind: "definition-new",
      target: "s.app",
      db: "my db",
      schema: null,
      definitionKind: "view",
    });
    const edit = editDefinitionHref("s.app", "shop", "a/b", "function", "it's 100%", "int, text");
    expect(edit).toBe(
      "/c/s.app/db/shop/schema/a%2Fb/definition/edit/function/it's%20100%25?args=int%2C%20text",
    );
    expect(parseExplorerPath(edit)).toEqual({
      kind: "definition-edit",
      target: "s.app",
      db: "shop",
      schema: "a/b",
      definitionKind: "function",
      name: "it's 100%",
      args: "int, text",
    });
    const procedure = editDefinitionHref("s.app", "shop", null, "procedure", "p", null);
    expect(parseExplorerPath(procedure)).toEqual({
      kind: "definition-edit",
      target: "s.app",
      db: "shop",
      schema: null,
      definitionKind: "procedure",
      name: "p",
      args: null,
    });
    expect(parseExplorerPath("/c/s.app/db/shop/definition/new/table")).toBeNull();
    expect(parseExplorerPath("/c/s.app/db/shop/definition/edit/view/")).toBeNull();
  });

  test("erdHref round-trips with and without a schema", () => {
    expect(erdHref("s.app", "shop", null)).toBe("/c/s.app/db/shop/erd");
    expect(erdHref("s.app", "shop", "public")).toBe("/c/s.app/db/shop/schema/public/erd");
    for (const db of ["a/b", "100%", "my db"]) {
      for (const schema of [null, "a/b", "it's"]) {
        expect(parseExplorerPath(erdHref("s.app", db, schema))).toEqual({
          kind: "erd",
          target: "s.app",
          db,
          schema,
        });
      }
    }
    // A table named "erd" is still a table.
    expect(parseExplorerPath("/c/s.app/db/shop/table/erd")).toMatchObject({ kind: "table" });
    expect(parseExplorerPath("/c/s.app/db/shop/schema/erd")).toBeNull();
    expect(parseExplorerPath("/c/s.app/db/%E0%A4%A/erd")).toBeNull();
  });

  test("printHref round-trips with and without a schema", () => {
    expect(printHref("s.app", "shop", null)).toBe("/c/s.app/db/shop/print");
    expect(printHref("s.app", "shop", "public")).toBe("/c/s.app/db/shop/schema/public/print");
    for (const db of ["a/b", "100%", "my db"]) {
      for (const schema of [null, "a/b", "it's"]) {
        expect(parseExplorerPath(printHref("s.app", db, schema))).toEqual({
          kind: "print",
          target: "s.app",
          db,
          schema,
        });
      }
    }
    // A table named "print" is still a table.
    expect(parseExplorerPath("/c/s.app/db/shop/table/print")).toMatchObject({ kind: "table" });
    expect(parseExplorerPath("/c/s.app/db/shop/schema/print")).toBeNull();
    expect(parseExplorerPath("/c/s.app/db/%E0%A4%A/print")).toBeNull();
  });

  test("other shapes and broken escapes are not explorer paths", () => {
    expect(parseExplorerPath("/c/")).toBeNull();
    expect(parseExplorerPath("/c/s.app/tables")).toBeNull();
    expect(parseExplorerPath("/c/s.app/db/")).toBeNull();
    expect(parseExplorerPath("/c/s.app/db/a/b")).toBeNull();
    expect(parseExplorerPath("/c/s.app/db/%E0%A4%A")).toBeNull();
    expect(parseExplorerPath("/c/s.app/db/shop/table/")).toBeNull();
    expect(parseExplorerPath("/c/s.app/db/shop/table/%E0%A4%A")).toBeNull();
  });
});
