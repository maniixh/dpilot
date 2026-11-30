import { describe, expect, test } from "bun:test";
import type { ColumnDesign, DraftIndex, SchemaFeatures, TableDesign } from "@dpilot/shared";
import {
  addColumn,
  addForeignKey,
  addIndex,
  blankDraft,
  changeCount,
  columnLock,
  columnStatus,
  draftFromDesign,
  dropSummary,
  isDirty,
  moveColumn,
  newDraftColumn,
  removeColumn,
  renameColumn,
  rowKeys,
  setDefaultKind,
  setPrimaryKey,
  togglePrimaryKey,
  updateColumn,
  updateIndex,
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

  test("setPrimaryKey replaces the key and keeps its name; empty clears it", () => {
    const named = { ...design, primaryKey: { name: "pk_orders", columns: ["id"] } };
    const draft = draftFromDesign(named);
    expect(setPrimaryKey(draft, ["id", "total"]).primaryKey).toEqual({
      name: "pk_orders",
      columns: ["id", "total"],
    });
    expect(setPrimaryKey(draft, []).primaryKey).toBeNull();
    expect(setPrimaryKey(blankDraft("mysql", null), ["id"]).primaryKey).toEqual({
      name: null,
      columns: ["id"],
    });
  });

  test("togglePrimaryKey adds a NOT NULL column and removes it again", () => {
    const draft = updateColumn(draftFromDesign({ ...design, primaryKey: null }), 1, {
      nullable: true,
    });
    const added = togglePrimaryKey(draft, "total");
    expect(added.primaryKey?.columns).toEqual(["total"]);
    expect(added.columns[1]?.nullable).toBe(false);
    expect(togglePrimaryKey(added, "total").primaryKey).toBeNull();
  });

  test("renameColumn follows the column through keys, indexes and foreign keys", () => {
    const withFk: TableDesign = {
      ...design,
      foreignKeys: [
        {
          name: "fk",
          columns: ["total"],
          refSchema: null,
          refTable: "x",
          refColumns: ["id"],
          onDelete: "no_action",
          onUpdate: "no_action",
          editable: true,
          reason: null,
        },
      ],
    };
    const draft = renameColumn(setPrimaryKey(draftFromDesign(withFk), ["total"]), 1, "amount");
    expect(draft.columns[1]).toMatchObject({ name: "amount", originalName: "total" });
    expect(draft.primaryKey?.columns).toEqual(["amount"]);
    expect(draft.indexes[0]?.parts).toEqual([{ column: "amount", direction: "asc", length: null }]);
    expect(draft.foreignKeys[0]?.columns).toEqual(["amount"]);
  });

  test("removeColumn drops the column from the primary key", () => {
    expect(removeColumn(draftFromDesign(design), 0).primaryKey).toBeNull();
  });

  test("removeColumn leaves emptied indexes and foreign keys out of the draft", () => {
    const byTotal = design.indexes[0];
    if (byTotal === undefined) throw new Error("fixture has an index");
    const withFk: TableDesign = {
      ...design,
      indexes: [
        ...design.indexes,
        {
          ...byTotal,
          name: "by_both",
          parts: [
            { column: "total", direction: "asc", length: null },
            { column: "note", direction: "asc", length: null },
          ],
        },
      ],
      foreignKeys: [
        {
          name: "fk",
          columns: ["total"],
          refSchema: null,
          refTable: "x",
          refColumns: ["id"],
          onDelete: "no_action",
          onUpdate: "no_action",
          editable: true,
          reason: null,
        },
      ],
    };
    const draft = removeColumn(draftFromDesign(withFk), 1);
    expect(draft.indexes.map((i) => i.name)).toEqual(["by_both"]);
    expect(draft.indexes[0]?.parts).toEqual([{ column: "note", direction: "asc", length: null }]);
    expect(draft.foreignKeys).toEqual([]);
    expect(validateDraft(draft, features)).toEqual([]);
  });

  test("draftFromDesign leaves the live AUTO_INCREMENT counter out of the draft", () => {
    const counted = { ...design, options: { ...design.options, autoIncrement: "42" } };
    const draft = draftFromDesign(counted);
    expect(draft.options.autoIncrement).toBeNull();
    expect(isDirty(counted, draft)).toBe(false);
  });

  test("rowKeys keep existing rows' keys through renames and number new rows in order", () => {
    let draft = addColumn(draftFromDesign(design), newDraftColumn("a"));
    draft = addColumn(draft, newDraftColumn("b"));
    const before = rowKeys(draft.columns);
    expect(before).toEqual(["old-id", "old-total", "old-note", "new-0", "new-1"]);
    const renamed = renameColumn(draft, 1, "amount");
    expect(rowKeys(renamed.columns)).toEqual(before);
    expect(rowKeys(moveColumn(draft, 2, 0).columns).slice(0, 3)).toEqual([
      "old-note",
      "old-id",
      "old-total",
    ]);
  });

  test("validateDraft flags keys that name a column that is gone", () => {
    const draft = updateColumn(draftFromDesign(design), 1, { name: "amount" });
    expect(validateDraft(draft, features)).toContain(
      'Index "by_total" uses the missing column "total".',
    );
  });

  test("columnLock gives the reason for a locked column and nothing for new ones", () => {
    const locked: TableDesign = {
      ...design,
      columns: [{ ...column("geo", "point"), editable: false, reason: "Spatial type" }],
    };
    const [first] = draftFromDesign(locked).columns;
    expect(first && columnLock(locked, first)).toBe("Spatial type");
    expect(columnLock(locked, newDraftColumn("x"))).toBeNull();
  });

  test("dropSummary counts what a draft removes", () => {
    const draft = removeColumn(removeColumn(draftFromDesign(design), 2), 1);
    expect(dropSummary(design, { ...draft, indexes: [], checks: [] })).toEqual([
      "2 columns",
      "1 index",
      "1 check",
    ]);
    expect(dropSummary(design, draftFromDesign(design))).toEqual([]);
  });

  test("setDefaultKind keeps the text between value and expression", () => {
    expect(setDefaultKind({ kind: "literal", text: "5" }, "expression")).toEqual({
      kind: "expression",
      sql: "5",
    });
    expect(setDefaultKind({ kind: "expression", sql: "now()" }, "none")).toEqual({ kind: "none" });
    expect(setDefaultKind({ kind: "none" }, "literal")).toEqual({ kind: "literal", text: "" });
  });

  test("columnStatus tells new, changed and untouched columns apart", () => {
    let draft = updateColumn(draftFromDesign(design), 1, { type: "bigint" });
    draft = addColumn(draft, newDraftColumn("extra"));
    const [id, total, , extra] = draft.columns;
    expect(id && columnStatus(design, id)).toBe("unchanged");
    expect(total && columnStatus(design, total)).toBe("changed");
    expect(extra && columnStatus(design, extra)).toBe("new");
  });

  test("validateDraft asks for a check expression", () => {
    const draft = draftFromDesign(design);
    const empty = { ...draft, checks: [{ name: "c", expression: " ", originalName: null }] };
    expect(validateDraft(empty, features)).toContain("Every check needs an expression.");
  });

  test("blankDraft starts a table with an auto-numbered key", () => {
    const mysql = blankDraft("mysql", null);
    expect(mysql.originalRef).toBeNull();
    expect(mysql.columns[0]).toMatchObject({ name: "id", autoIncrement: "auto_increment" });
    expect(mysql.primaryKey?.columns).toEqual(["id"]);
    const pg = blankDraft("postgres", "public");
    expect(pg.ref.schema).toBe("public");
    expect(pg.columns[0]).toMatchObject({ autoIncrement: "identity_by_default", nullable: false });
    expect(blankDraft("mysql", "mysql").ref.schema).toBeNull();
  });

  test("validateDraft covers indexes and foreign keys, and edits on every tab count", () => {
    const loaded = draftFromDesign(design);
    const withIndex = addIndex(loaded, {
      ...newDraftIndexFor("dup"),
      parts: [
        { column: "total", direction: "asc", length: null },
        { column: "total", direction: "desc", length: null },
      ],
    });
    expect(validateDraft(withIndex, features).join(" ")).toContain("more than once");
    const withFk = addForeignKey(withIndex, {
      name: "fk_1",
      columns: ["id", "total"],
      refSchema: null,
      refTable: "p",
      refColumns: ["id"],
      onDelete: "cascade",
      onUpdate: "no_action",
      originalName: null,
    });
    expect(validateDraft(withFk, features).join(" ")).toContain("2 columns but 1 referenced");
    const edited = updateIndex(updateColumn(withFk, 1, { type: "bigint" }), 0, { unique: true });
    expect(changeCount(design, edited)).toBe(4);
  });
});

function newDraftIndexFor(name: string): DraftIndex {
  return {
    name,
    unique: false,
    method: "btree",
    parts: [],
    predicate: null,
    fulltextConfig: null,
    originalName: null,
  };
}
