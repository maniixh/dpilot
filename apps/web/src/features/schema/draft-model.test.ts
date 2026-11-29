import { describe, expect, test } from "bun:test";
import type { ColumnDesign, SchemaFeatures, TableDesign } from "@dpilot/shared";
import {
  addColumn,
  changeCount,
  draftFromDesign,
  isDirty,
  moveColumn,
  newDraftColumn,
  removeColumn,
  updateColumn,
  validateDraft,
} from "./draft-model.ts";

function column(name: string, type = "int"): ColumnDesign {
  return {
    name,
    type,
    nullable: false,
    default: { kind: "none" },
    comment: "",
    collation: null,
    generated: null,
    autoIncrement: "none",
    onUpdate: null,
    invisible: false,
    editable: true,
    reason: null,
  };
}

const design: TableDesign = {
  ref: { schema: null, table: "orders" },
  comment: "",
  options: { engine: "InnoDB", collation: null, autoIncrement: null },
  columns: [column("id"), column("total"), column("note", "text")],
  primaryKey: { name: null, columns: ["id"] },
  indexes: [
    {
      name: "by_total",
      unique: false,
      method: "btree",
      parts: [{ column: "total", direction: "asc", length: null }],
      predicate: null,
      fulltextConfig: null,
      editable: true,
      reason: null,
    },
  ],
  checks: [{ name: "positive", expression: "total > 0", editable: true, reason: null }],
  foreignKeys: [],
  incomingForeignKeys: [],
  triggers: [],
  version: "v1",
};

const features: SchemaFeatures = {
  columnPosition: true,
  checks: true,
  renameColumn: true,
  virtualGenerated: true,
  nullsNotDistinct: false,
  dropDatabaseForce: false,
};

describe("draft-model", () => {
  test("draftFromDesign sets originalName to name", () => {
    const draft = draftFromDesign(design);
    expect(draft.columns.map((c) => c.originalName)).toEqual(["id", "total", "note"]);
    expect(draft.indexes[0]?.originalName).toBe("by_total");
    expect(draft.checks[0]?.originalName).toBe("positive");
    expect(draft.originalRef).toEqual(design.ref);
  });

  test("isDirty is false right after loading", () => {
    const draft = draftFromDesign(design);
    expect(isDirty(design, draft)).toBe(false);
    expect(changeCount(design, draft)).toBe(0);
  });

  test("renaming a column keeps originalName", () => {
    const draft = updateColumn(draftFromDesign(design), 1, { name: "amount" });
    expect(draft.columns[1]).toMatchObject({ name: "amount", originalName: "total" });
    expect(isDirty(design, draft)).toBe(true);
  });

  test("removing a new column leaves no trace", () => {
    const added = addColumn(draftFromDesign(design), newDraftColumn("extra"));
    expect(isDirty(design, added)).toBe(true);
    const removed = removeColumn(added, 3);
    expect(removed).toEqual(draftFromDesign(design));
    expect(isDirty(design, removed)).toBe(false);
  });

  test("changeCount counts each edited item once", () => {
    let draft = draftFromDesign(design);
    draft = updateColumn(draft, 1, { name: "amount", type: "bigint", nullable: true });
    draft = removeColumn(draft, 2);
    draft = addColumn(draft, newDraftColumn("extra"));
    draft = moveColumn(draft, 1, 0);
    expect(changeCount(design, draft)).toBe(3);
    expect(changeCount(design, { ...draft, comment: "hello" })).toBe(4);
  });

  test("validateDraft reports duplicate names and an empty name", () => {
    let draft = draftFromDesign(design);
    expect(validateDraft(draft, features)).toEqual([]);
    draft = updateColumn(draft, 1, { name: "id" });
    draft = updateColumn(draft, 2, { name: " " });
    const problems = validateDraft(draft, features);
    expect(problems).toContain('Column name "id" is used more than once.');
    expect(problems).toContain("Every column needs a name.");
  });

  test("moveColumn sets after to the preceding column, or first", () => {
    const draft = draftFromDesign(design);
    const moved = moveColumn(draft, 2, 0);
    expect(moved.columns.map((c) => c.name)).toEqual(["note", "id", "total"]);
    expect(moved.columns[0]?.after).toBe("first");
    const down = moveColumn(draft, 0, 1);
    expect(down.columns.map((c) => c.name)).toEqual(["total", "id", "note"]);
    expect(down.columns[1]?.after).toBe("total");
  });
});
