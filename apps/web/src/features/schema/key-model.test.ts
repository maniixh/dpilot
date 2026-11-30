import { describe, expect, test } from "bun:test";
import type { DraftForeignKey, DraftIndex, TableDraft } from "@dpilot/shared";
import { blankDraft } from "./draft-model.ts";
import {
  addFkPair,
  addIndexPart,
  canBeUnique,
  fkColumnsMatch,
  fkTypeWarnings,
  indexKinds,
  indexProblems,
  moveIndexPart,
  newDraftForeignKey,
  newDraftIndex,
  partCapabilities,
  removeFkPair,
  removeIndexPart,
  setFkTarget,
  setIndexMethod,
  typesCompatible,
  updateFkPair,
  updateIndexPart,
} from "./key-model.ts";

const index = (patch: Partial<DraftIndex> = {}): DraftIndex => ({
  name: "idx",
  unique: false,
  method: "btree",
  parts: [{ column: "a", direction: "asc", length: null }],
  predicate: null,
  fulltextConfig: null,
  originalName: null,
  ...patch,
});

const fk = (patch: Partial<DraftForeignKey> = {}): DraftForeignKey => ({
  name: "fk",
  columns: ["a"],
  refSchema: null,
  refTable: "parent",
  refColumns: ["id"],
  onDelete: "no_action",
  onUpdate: "no_action",
  originalName: null,
  ...patch,
});

describe("index editing", () => {
  test("addIndexPart skips a column already in the index", () => {
    const once = addIndexPart(index(), "b");
    expect(once.parts).toHaveLength(2);
    expect(addIndexPart(once, "b")).toBe(once);
  });

  test("indexProblems reports a column used twice and an empty index", () => {
    const twice = index({
      parts: [
        { column: "a", direction: "asc", length: null },
        { column: "a", direction: "desc", length: null },
      ],
    });
    expect(indexProblems(twice).join(" ")).toContain('uses the column "a" more than once');
    expect(indexProblems(index({ parts: [] })).join(" ")).toContain("at least one column");
    expect(indexProblems(index())).toEqual([]);
  });

  test("part edits keep the order and leave the other parts alone", () => {
    const base = addIndexPart(addIndexPart(index(), "b"), "c");
    const moved = moveIndexPart(base, 2, 0);
    expect(moved.parts.map((p) => ("column" in p ? p.column : "?"))).toEqual(["c", "a", "b"]);
    expect(moveIndexPart(base, 0, -1)).toBe(base);
    const edited = updateIndexPart(base, 1, { direction: "desc", length: 10 });
    expect(edited.parts[1]).toEqual({ column: "b", direction: "desc", length: 10 });
    expect(removeIndexPart(edited, 0).parts).toHaveLength(2);
  });

  test("an expression part ignores column patches", () => {
    const withExpression = index({ parts: [{ expression: "lower(a)" }] });
    expect(updateIndexPart(withExpression, 0, { direction: "desc" })).toBe(withExpression);
  });

  test("each engine offers its own kinds, and only btree can be unique on Postgres", () => {
    expect(indexKinds("mysql")).toEqual(["btree", "fulltext", "spatial"]);
    expect(indexKinds("postgres")).toContain("gin");
    expect(canBeUnique("postgres", "btree")).toBe(true);
    expect(canBeUnique("postgres", "gin")).toBe(false);
    expect(canBeUnique("mysql", "fulltext")).toBe(false);
  });

  test("part capabilities follow the engine and kind", () => {
    expect(partCapabilities("mysql", "btree")).toEqual({ direction: true, length: true });
    expect(partCapabilities("mysql", "fulltext")).toEqual({ direction: false, length: false });
    expect(partCapabilities("postgres", "btree")).toEqual({ direction: true, length: false });
    expect(partCapabilities("postgres", "gin")).toEqual({ direction: false, length: false });
  });

  test("setIndexMethod clears what the new kind can't have", () => {
    const wide = index({
      unique: true,
      parts: [{ column: "a", direction: "desc", length: 8 }],
    });
    const full = setIndexMethod("mysql", wide, "fulltext", "english");
    expect(full).toMatchObject({ method: "fulltext", unique: false, fulltextConfig: null });
    expect(full.parts).toEqual([{ column: "a", direction: "asc", length: null }]);
    expect(setIndexMethod("postgres", wide, "fulltext", "simple").fulltextConfig).toBe("simple");
    expect(setIndexMethod("postgres", wide, "btree", "simple").fulltextConfig).toBeNull();
  });

  test("newDraftIndex picks a free name", () => {
    const draft: TableDraft = {
      ...blankDraft("mysql", null),
      indexes: [index({ name: "idx_1" })],
    };
    expect(newDraftIndex(draft, "id")).toMatchObject({
      name: "idx_2",
      originalName: null,
      parts: [{ column: "id", direction: "asc", length: null }],
    });
  });
});

describe("foreign key editing", () => {
  test("fkColumnsMatch reports mismatched counts", () => {
    expect(fkColumnsMatch(fk({ columns: ["a", "b"], refColumns: ["id"] }))).toEqual([
      'Foreign key "fk" has 2 columns but 1 referenced column.',
    ]);
    expect(fkColumnsMatch(fk())).toEqual([]);
  });

  test("fkColumnsMatch asks for unfilled pairs and a table", () => {
    const problems = fkColumnsMatch(fk({ columns: [""], refColumns: [""], refTable: "" }));
    expect(problems.join(" ")).toContain("referenced table");
    expect(problems.join(" ")).toContain("every column pair");
  });

  test("pair edits keep both lists the same length", () => {
    const added = addFkPair(fk());
    expect(added).toMatchObject({ columns: ["a", ""], refColumns: ["id", ""] });
    const set = updateFkPair(added, 1, { column: "b", refColumn: "other" });
    expect(set).toMatchObject({ columns: ["a", "b"], refColumns: ["id", "other"] });
    expect(removeFkPair(set, 0)).toMatchObject({ columns: ["b"], refColumns: ["other"] });
  });

  test("the last pair can't be removed", () => {
    const only = fk();
    expect(removeFkPair(only, 0)).toBe(only);
  });

  test("setFkTarget clears the referenced columns only when the table changes", () => {
    const same = fk();
    expect(setFkTarget(same, null, "parent")).toBe(same);
    expect(setFkTarget(same, null, "other")).toMatchObject({
      refTable: "other",
      refColumns: [""],
      columns: ["a"],
    });
    expect(setFkTarget(same, "s2", "parent").refSchema).toBe("s2");
  });

  test("newDraftForeignKey starts with one empty pair and the table's schema on Postgres", () => {
    const draft = { ...blankDraft("postgres", "public"), foreignKeys: [fk({ name: "fk_1" })] };
    expect(newDraftForeignKey(draft, "postgres")).toMatchObject({
      name: "fk_2",
      refSchema: "public",
      refTable: "",
      columns: [""],
      refColumns: [""],
      originalName: null,
    });
    expect(newDraftForeignKey(blankDraft("mysql", null), "mysql").refSchema).toBeNull();
  });
});

describe("type compatibility", () => {
  test("ignores display widths, case and integer aliases", () => {
    expect(typesCompatible("int(11)", "INT")).toBe(true);
    expect(typesCompatible("integer", "int4")).toBe(true);
    expect(typesCompatible("varchar(20)", "varchar(40)")).toBe(true);
  });

  test("tells apart different families and signedness", () => {
    expect(typesCompatible("int", "varchar(10)")).toBe(false);
    expect(typesCompatible("int unsigned", "int")).toBe(false);
    expect(typesCompatible("bigint", "int")).toBe(false);
  });

  test("fkTypeWarnings names each mismatched pair", () => {
    const warnings = fkTypeWarnings(
      fk({ columns: ["a", "b"], refColumns: ["id", "code"] }),
      { a: "bigint", b: "varchar(5)" },
      { id: "bigint", code: "int" },
    );
    expect(warnings).toEqual(['"b" (varchar(5)) and "code" (int) have different types.']);
  });
});
