import { describe, expect, test } from "bun:test";
import type { ColumnDesign, Dialect, TableDesign, TableDraft } from "@dpilot/shared";
import { diff } from "./design-diff.ts";
import { SchemaError } from "./types.ts";

const ctx = { dialect: "mysql" as Dialect, userTypes: new Set<string>() };

function column(name: string, type: string, extra: Partial<ColumnDesign> = {}): ColumnDesign {
  return {
    name,
    type,
    nullable: true,
    default: { kind: "none" },
    comment: "",
    collation: null,
    generated: null,
    autoIncrement: "none",
    onUpdate: null,
    invisible: false,
    editable: true,
    reason: null,
    ...extra,
  };
}

function fixture(): TableDesign {
  return {
    ref: { schema: null, table: "orders" },
    comment: "Orders",
    options: { engine: "InnoDB", collation: "utf8mb4_general_ci", autoIncrement: "10" },
    columns: [
      column("id", "bigint", { nullable: false, autoIncrement: "auto_increment" }),
      column("user_id", "int", { nullable: false }),
      column("note", "varchar(10)", { comment: "free text", collation: "utf8mb4_bin" }),
      column("status", "varchar(20)", { default: { kind: "literal", text: "new" } }),
    ],
    primaryKey: { name: null, columns: ["id"] },
    indexes: [
      {
        name: "idx_user",
        unique: false,
        method: "btree",
        parts: [{ column: "user_id", direction: "asc", length: null }],
        predicate: null,
        fulltextConfig: null,
        editable: true,
        reason: null,
      },
    ],
    checks: [{ name: "chk_id", expression: "id > 0", editable: true, reason: null }],
    foreignKeys: [
      {
        name: "fk_user",
        columns: ["user_id"],
        refSchema: null,
        refTable: "users",
        refColumns: ["id"],
        onDelete: "cascade",
        onUpdate: "no_action",
        editable: true,
        reason: null,
      },
    ],
    incomingForeignKeys: [],
    triggers: [],
    version: "v1",
  };
}

function draftOf(design: TableDesign): TableDraft {
  return {
    ref: design.ref,
    originalRef: design.ref,
    comment: design.comment,
    options: design.options,
    columns: design.columns.map(({ editable: _e, reason: _r, ...rest }) => ({
      ...rest,
      originalName: rest.name,
      using: null,
      after: null,
    })),
    primaryKey: design.primaryKey,
    indexes: design.indexes.map(({ editable: _e, reason: _r, ...rest }) => ({
      ...rest,
      originalName: rest.name,
    })),
    checks: design.checks.map(({ editable: _e, reason: _r, ...rest }) => ({
      ...rest,
      originalName: rest.name,
    })),
    foreignKeys: design.foreignKeys.map(({ editable: _e, reason: _r, ...rest }) => ({
      ...rest,
      originalName: rest.name,
    })),
  };
}

function kinds(original: TableDesign, draft: TableDraft, dialect: Dialect = "mysql") {
  return diff(original, draft, { dialect, userTypes: new Set() }).map((c) => c.kind);
}

function failure(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof SchemaError) {
      expect(error.code).toBe("invalid_request");
      return error.message;
    }
    throw error;
  }
  throw new Error("expected a SchemaError");
}

describe("design diff", () => {
  test("an unchanged draft yields no changes", () => {
    const design = fixture();
    expect(diff(design, draftOf(design), ctx)).toEqual([]);
  });

  test("a null auto-increment in the draft leaves the counter alone", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.options = { ...draft.options, autoIncrement: null };
    expect(diff(design, draft, ctx)).toEqual([]);
    draft.options = { ...draft.options, autoIncrement: "500" };
    expect(diff(design, draft, ctx)).toEqual([
      { kind: "table_options", options: { autoIncrement: "500" } },
    ]);
  });

  test("type comparison is semantic", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.columns[2] = { ...draft.columns[2]!, type: "VARCHAR( 10 )" };
    expect(diff(design, draft, ctx)).toEqual([]);
  });

  test("rename is told apart from drop and add", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.columns[3] = { ...draft.columns[3]!, name: "state" };
    const changes = diff(design, draft, ctx);
    expect(changes).toEqual([{ kind: "rename_column", from: "status", to: "state" }]);
  });

  test("a renamed column keeps the keys and indexes that use it unchanged", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.columns[1] = { ...draft.columns[1]!, name: "owner_id" };
    draft.indexes[0] = {
      ...draft.indexes[0]!,
      parts: [{ column: "owner_id", direction: "asc", length: null }],
    };
    draft.foreignKeys[0] = { ...draft.foreignKeys[0]!, columns: ["owner_id"] };
    expect(kinds(design, draft)).toEqual(["rename_column"]);
  });

  test("a new column is an add and a missing one is a drop", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.columns = [
      ...draft.columns.filter((c) => c.name !== "note"),
      { ...draftOf(design).columns[3]!, name: "extra", originalName: null },
    ];
    const changes = diff(design, draft, ctx);
    expect(changes.map((c) => c.kind).sort()).toEqual(["add_column", "drop_column"]);
    const dropped = changes.find((c) => c.kind === "drop_column");
    expect(dropped?.kind === "drop_column" && dropped.column.name).toBe("note");
  });

  test("changing only the comment yields one alter_column with changed = [comment]", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.columns[2] = { ...draft.columns[2]!, comment: "other" };
    const changes = diff(design, draft, ctx);
    expect(changes).toHaveLength(1);
    const change = changes[0];
    if (change?.kind !== "alter_column") throw new Error("expected alter_column");
    expect(change.changed).toEqual(["comment"]);
    expect(change.name).toBe("note");
    expect(change.before.comment).toBe("free text");
    expect(change.after.comment).toBe("other");
  });

  test("a set position counts as a change", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.columns[3] = { ...draft.columns[3]!, after: "first" };
    const [change] = diff(design, draft, ctx);
    expect(change?.kind === "alter_column" && change.changed).toEqual(["position"]);
  });

  test("a rename plus an edit carries the new name", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.columns[3] = { ...draft.columns[3]!, name: "state", nullable: false };
    const changes = diff(design, draft, ctx);
    expect(changes.map((c) => c.kind)).toEqual(["rename_column", "alter_column"]);
    const alter = changes[1];
    expect(alter?.kind === "alter_column" && alter.name).toBe("state");
  });

  test("changing index columns yields drop_index then add_index", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.indexes[0] = {
      ...draft.indexes[0]!,
      name: "idx_new",
      parts: [{ column: "note", direction: "asc", length: null }],
    };
    const changes = diff(design, draft, ctx);
    expect(changes.map((c) => c.kind)).toEqual(["drop_index", "add_index"]);
    const added = changes[1];
    expect(added?.kind === "add_index" && added.index.name).toBe("idx_new");
  });

  test("renaming only an index yields rename_index", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.indexes[0] = { ...draft.indexes[0]!, name: "idx_owner" };
    expect(diff(design, draft, ctx)).toEqual([
      { kind: "rename_index", from: "idx_user", to: "idx_owner" },
    ]);
  });

  test("changing FK actions yields drop_fk then add_fk", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.foreignKeys[0] = { ...draft.foreignKeys[0]!, onDelete: "restrict" };
    expect(kinds(design, draft)).toEqual(["drop_fk", "add_fk"]);
  });

  test("renaming only an FK or changing a check also drops and adds", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.foreignKeys[0] = { ...draft.foreignKeys[0]!, name: "fk_owner" };
    draft.checks[0] = { ...draft.checks[0]!, expression: "id > 1" };
    expect(kinds(design, draft)).toEqual(["drop_fk", "drop_check", "add_check", "add_fk"]);
  });

  test("rejects changing a non-editable check or foreign key, but allows dropping it", () => {
    const design = fixture();
    design.checks[0] = { ...design.checks[0]!, editable: false, reason: "NOT VALID" };
    design.foreignKeys[0] = { ...design.foreignKeys[0]!, editable: false, reason: "DEFERRABLE" };

    const checkEdit = draftOf(design);
    checkEdit.checks[0] = { ...checkEdit.checks[0]!, expression: "id > 1" };
    expect(failure(() => diff(design, checkEdit, ctx))).toContain("chk_id");

    const fkEdit = draftOf(design);
    fkEdit.foreignKeys[0] = { ...fkEdit.foreignKeys[0]!, onDelete: "restrict" };
    expect(failure(() => diff(design, fkEdit, ctx))).toContain("fk_user");

    const fkRename = draftOf(design);
    fkRename.columns[1] = { ...fkRename.columns[1]!, name: "owner_id" };
    fkRename.indexes = [];
    expect(failure(() => diff(design, fkRename, ctx))).toContain("fk_user");

    const dropped = draftOf(design);
    dropped.columns.splice(1, 1);
    dropped.indexes = [];
    expect(failure(() => diff(design, dropped, ctx))).toContain("fk_user");

    const drops = draftOf(design);
    drops.checks = [];
    drops.foreignKeys = [];
    expect(kinds(design, drops)).toEqual(["drop_fk", "drop_check"]);
    expect(diff(design, draftOf(design), ctx)).toEqual([]);
  });

  test("an auto-increment option change needs the draft to differ from the original", () => {
    const design = fixture();
    const draft = draftOf(design);
    expect(diff(design, draft, ctx)).toEqual([]);
    draft.options = { ...draft.options, autoIncrement: "50" };
    expect(diff(design, draft, ctx)).toEqual([
      { kind: "table_options", options: { autoIncrement: "50" } },
    ]);
  });

  test("primary key changes drop the old key early and add the new one after columns", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.primaryKey = { name: null, columns: ["id", "user_id"] };
    expect(diff(design, draft, ctx)).toEqual([
      { kind: "drop_primary_key", primaryKey: { name: null, columns: ["id"] } },
      { kind: "add_primary_key", primaryKey: { name: null, columns: ["id", "user_id"] } },
    ]);
    draft.primaryKey = null;
    expect(kinds(design, draft)).toEqual(["drop_primary_key"]);
  });

  test("chained column renames run with each target name free", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.columns[2] = { ...draft.columns[2]!, name: "status" };
    draft.columns[3] = { ...draft.columns[3]!, name: "state" };
    const renames = diff(design, draft, ctx).filter((c) => c.kind === "rename_column");
    expect(renames).toEqual([
      { kind: "rename_column", from: "status", to: "state" },
      { kind: "rename_column", from: "note", to: "status" },
    ]);
  });

  test("swapping column or index names is rejected", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.columns[2] = { ...draft.columns[2]!, name: "status" };
    draft.columns[3] = { ...draft.columns[3]!, name: "note" };
    expect(failure(() => diff(design, draft, ctx))).toContain("Swapping");

    const withTwo = fixture();
    withTwo.indexes.push({ ...withTwo.indexes[0]!, name: "idx_b" });
    const indexDraft = draftOf(withTwo);
    indexDraft.indexes[0] = { ...indexDraft.indexes[0]!, name: "idx_b" };
    indexDraft.indexes[1] = { ...indexDraft.indexes[1]!, name: "idx_user" };
    expect(failure(() => diff(withTwo, indexDraft, ctx))).toContain("Swapping");
  });

  test("chained index renames are ordered", () => {
    const design = fixture();
    design.indexes.push({ ...design.indexes[0]!, name: "idx_b" });
    const draft = draftOf(design);
    draft.indexes[0] = { ...draft.indexes[0]!, name: "idx_b" };
    draft.indexes[1] = { ...draft.indexes[1]!, name: "idx_c" };
    const renames = diff(design, draft, ctx);
    expect(renames).toEqual([
      { kind: "rename_index", from: "idx_b", to: "idx_c" },
      { kind: "rename_index", from: "idx_user", to: "idx_b" },
    ]);
  });

  test("a dropped column re-added under the same name redoes what used it", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.columns[1] = { ...draft.columns[1]!, originalName: null };
    draft.checks[0] = { ...draft.checks[0]!, expression: "id > 0" };
    design.checks.push({
      name: "chk_user",
      expression: "user_id > 0",
      editable: true,
      reason: null,
    });
    draft.checks.push({ name: "chk_user", expression: "user_id > 0", originalName: "chk_user" });
    draft.primaryKey = { name: null, columns: ["id"] };
    const list = kinds(design, draft);
    expect(list).toEqual([
      "drop_fk",
      "drop_check",
      "drop_index",
      "drop_column",
      "add_column",
      "add_index",
      "add_check",
      "add_fk",
    ]);

    const pkDesign = fixture();
    pkDesign.primaryKey = { name: null, columns: ["user_id"] };
    const pkDraft = draftOf(pkDesign);
    pkDraft.columns[1] = { ...pkDraft.columns[1]!, originalName: null };
    expect(kinds(pkDesign, pkDraft)).toContain("drop_primary_key");
    expect(kinds(pkDesign, pkDraft)).toContain("add_primary_key");
  });

  test("changes come out in apply order with the table rename last", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.ref = { schema: null, table: "orders2" };
    draft.comment = "New";
    draft.primaryKey = { name: null, columns: ["user_id"] };
    draft.columns = [
      ...draft.columns.filter((c) => c.name !== "note"),
      { ...draft.columns[3]!, name: "extra", originalName: null },
    ];
    draft.columns[2] = { ...draft.columns[2]!, name: "state", nullable: false };
    draft.indexes[0] = { ...draft.indexes[0]!, unique: true };
    expect(kinds(design, draft)).toEqual([
      "drop_index",
      "drop_primary_key",
      "drop_column",
      "rename_column",
      "alter_column",
      "add_column",
      "add_primary_key",
      "add_index",
      "table_comment",
      "rename_table",
    ]);
  });

  test("unchanged existing types are not re-parsed", () => {
    const design = fixture();
    design.columns[2] = column("note", "regclass_thing(4326)");
    const draft = draftOf(design);
    draft.columns[3] = { ...draft.columns[3]!, comment: "x" };
    expect(kinds(design, draft)).toEqual(["alter_column"]);
    draft.columns[2] = { ...draft.columns[2]!, type: "regclass_other" };
    expect(failure(() => diff(design, draft, ctx))).toContain("note");
  });

  test("table comment and options carry only what changed", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.comment = "New";
    draft.options = { ...draft.options, engine: "MyISAM" };
    draft.ref = { schema: null, table: "orders2" };
    const changes = diff(design, draft, ctx);
    expect(changes).toContainEqual({ kind: "table_comment", comment: "New" });
    expect(changes).toContainEqual({ kind: "table_options", options: { engine: "MyISAM" } });
    expect(changes.map((c) => c.kind)).toContain("rename_table");
  });

  test("a draft that edits a non-editable column is rejected but dropping is fine", () => {
    const design = fixture();
    design.columns[2] = column("note", "varchar(10)", { editable: false, reason: "odd" });
    const draft = draftOf(design);
    expect(diff(design, draft, ctx)).toEqual([]);
    draft.columns[2] = { ...draft.columns[2]!, comment: "x" };
    expect(failure(() => diff(design, draft, ctx))).toContain("note");
    draft.columns.splice(2, 1);
    expect(kinds(design, draft)).toEqual(["drop_column"]);
  });

  test("a non-editable index cannot be altered", () => {
    const design = fixture();
    design.indexes[0] = { ...design.indexes[0]!, editable: false, reason: "odd" };
    const draft = draftOf(design);
    draft.indexes[0] = { ...draft.indexes[0]!, unique: true };
    expect(failure(() => diff(design, draft, ctx))).toContain("idx_user");
  });

  test("rejects duplicate names, honouring dialect case rules", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.columns[3] = { ...draft.columns[3]!, name: "NOTE" };
    expect(failure(() => diff(design, draft, ctx))).toContain("Duplicate");
    expect(() => diff(design, draft, { dialect: "postgres", userTypes: new Set() })).not.toThrow();
  });

  test("rejects a primary key naming a missing column", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.primaryKey = { name: null, columns: ["nope"] };
    expect(failure(() => diff(design, draft, ctx))).toContain("nope");
  });

  test("rejects an FK whose column counts differ", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.foreignKeys[0] = { ...draft.foreignKeys[0]!, refColumns: ["id", "other"] };
    expect(failure(() => diff(design, draft, ctx))).toContain("fk_user");
  });

  test("rejects a bad type, an empty name and an over-long identifier", () => {
    const design = fixture();
    const bad = draftOf(design);
    bad.columns[0] = { ...bad.columns[0]!, type: "int; drop table t" };
    expect(failure(() => diff(design, bad, ctx))).toContain("id");

    const empty = draftOf(design);
    empty.columns[3] = { ...empty.columns[3]!, name: " " };
    expect(failure(() => diff(design, empty, ctx))).toContain("empty");

    const long = draftOf(design);
    long.columns[3] = { ...long.columns[3]!, name: "x".repeat(65) };
    expect(failure(() => diff(design, long, ctx))).toContain("64");

    const pg = draftOf(design);
    pg.columns[3] = { ...pg.columns[3]!, name: "é".repeat(32) };
    expect(
      failure(() => diff(design, pg, { dialect: "postgres", userTypes: new Set() })),
    ).toContain("63");
  });

  test("accepts known user types", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.columns[3] = { ...draft.columns[3]!, type: "mood" };
    const changes = diff(design, draft, { dialect: "postgres", userTypes: new Set(["mood"]) });
    expect(changes.map((c) => c.kind)).toEqual(["alter_column"]);
  });

  test("rejects an originalName that does not exist and a ref mismatch", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.columns[3] = { ...draft.columns[3]!, originalName: "ghost" };
    expect(failure(() => diff(design, draft, ctx))).toContain("ghost");

    const other = draftOf(design);
    other.originalRef = { schema: null, table: "else" };
    expect(failure(() => diff(design, other, ctx))).toContain("original");
  });

  test("create diff contains one create_table", () => {
    const draft = draftOf(fixture());
    draft.originalRef = null;
    for (const c of draft.columns) c.originalName = null;
    for (const i of draft.indexes) i.originalName = null;
    for (const c of draft.checks) c.originalName = null;
    for (const f of draft.foreignKeys) f.originalName = null;
    const changes = diff(null, draft, ctx);
    expect(changes).toEqual([{ kind: "create_table", draft }]);
    draft.originalRef = { schema: null, table: "orders" };
    expect(failure(() => diff(null, draft, ctx))).toContain("original");
  });
});
