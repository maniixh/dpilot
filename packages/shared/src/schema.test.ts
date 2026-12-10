import { describe, expect, test } from "bun:test";
import {
  databaseOpSchema,
  defaultValueSchema,
  type TableDraft,
  tableDraftSchema,
  tableOpSchema,
} from "./schema.ts";

function draftColumn(name: string): TableDraft["columns"][number] {
  return {
    name,
    type: "int",
    nullable: true,
    default: { kind: "none" },
    comment: "",
    collation: null,
    generated: null,
    autoIncrement: "none",
    onUpdate: null,
    invisible: false,
    originalName: null,
    using: null,
    after: null,
  };
}

function draft(overrides: Partial<TableDraft> = {}): TableDraft {
  return {
    ref: { schema: null, table: "t" },
    originalRef: null,
    comment: "",
    options: { engine: null, collation: null, autoIncrement: null },
    columns: [draftColumn("id")],
    primaryKey: null,
    indexes: [],
    checks: [],
    foreignKeys: [],
    ...overrides,
  };
}

describe("schema contracts", () => {
  test("accepts a minimal draft", () => {
    expect(tableDraftSchema.safeParse(draft()).success).toBe(true);
  });

  test("rejects 1001 columns", () => {
    const columns = Array.from({ length: 1001 }, (_, i) => draftColumn(`c${i}`));
    expect(tableDraftSchema.safeParse(draft({ columns })).success).toBe(false);
  });

  test("rejects a 65537-byte check expression", () => {
    const checks = [{ name: "c", expression: "x".repeat(65537), originalName: null }];
    expect(tableDraftSchema.safeParse(draft({ checks })).success).toBe(false);
  });

  test("rejects unknown keys", () => {
    expect(tableDraftSchema.safeParse({ ...draft(), extra: 1 }).success).toBe(false);
  });

  test("rejects a literal default without text", () => {
    expect(defaultValueSchema.safeParse({ kind: "literal" }).success).toBe(false);
  });

  test("rejects a database drop without confirmName", () => {
    const op = { kind: "drop", name: "d", force: false };
    expect(databaseOpSchema.safeParse(op).success).toBe(false);
  });

  test("accepts a truncate table op", () => {
    expect(tableOpSchema.safeParse({ kind: "truncate" }).success).toBe(true);
  });
});
