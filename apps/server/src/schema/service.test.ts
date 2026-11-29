import { beforeEach, expect, test } from "bun:test";
import type {
  ApplyResult,
  EngineId,
  SchemaOptions,
  TableDesign,
  TableDraft,
  TableRef,
} from "@dpilot/shared";
import type { AdapterContext } from "../engines/types.ts";
import type { Explorer } from "../explorer/types.ts";
import { column, draftOf, newDraft } from "../testing/schema-fixtures.ts";
import { createSchemaService } from "./service.ts";
import { type SchemaAdapter, SchemaError } from "./types.ts";

const ref: TableRef = { schema: null, table: "notes" };
const features = {
  columnPosition: true,
  checks: true,
  renameColumn: true,
  virtualGenerated: true,
  nullsNotDistinct: false,
  dropDatabaseForce: false,
};

function designOf(version: string): TableDesign {
  const id = { ...column("id", "int", { nullable: false }), editable: true, reason: null };
  const body = { ...column("body", "text"), editable: true, reason: null };
  const strip = ({ originalName: _o, using: _u, after: _a, ...rest }: ReturnType<typeof column>) =>
    rest;
  return {
    ref,
    comment: "",
    options: { engine: "InnoDB", collation: null, autoIncrement: null },
    columns: [
      { ...strip(id), editable: true, reason: null },
      { ...strip(body), editable: true, reason: null },
    ],
    primaryKey: null,
    indexes: [],
    checks: [],
    foreignKeys: [],
    incomingForeignKeys: [],
    triggers: [],
    version,
  };
}

let current: TableDesign;
let ran: { statements: string[]; atomic: boolean }[];
let runError: SchemaError | null;
let readOnly: boolean;
let touched: number;
let invalidated: string[];
let engine: EngineId;

const adapter: SchemaAdapter = {
  design: async () => {
    touched++;
    return current;
  },
  ddl: async () => "CREATE TABLE notes;",
  options: async () => {
    touched++;
    return {
      engines: [],
      charsets: [],
      collations: [],
      types: [],
      fulltextConfigs: [],
      features,
    } satisfies SchemaOptions;
  },
  literalMode: async () => ({ dialect: "mysql", backslashEscapes: true }),
  run: async (_db, statements, atomic): Promise<ApplyResult> => {
    ran.push({ statements, atomic });
    if (runError) throw runError;
    return { applied: statements };
  },
  userTypes: async () => new Set(),
  close: async () => {},
};

const host: Pick<Explorer, "schema" | "invalidate"> = {
  schema: async (_target, use) => {
    const ctx: AdapterContext = { managed: false, readOnly };
    return use(adapter, ctx, engine);
  },
  invalidate: (target, db) => {
    invalidated.push(`${target}/${db}`);
  },
};

const service = createSchemaService(host);

beforeEach(() => {
  current = designOf("v1");
  ran = [];
  runError = null;
  readOnly = false;
  touched = 0;
  invalidated = [];
  engine = "mysql";
});

function dropBody(): TableDraft {
  const draft = draftOf(current);
  return { ...draft, columns: draft.columns.filter((c) => c.name !== "body") };
}

test("preview and apply run the same statements", async () => {
  const draft = draftOf(current);
  const edited = { ...draft, comment: "hello" };
  const preview = await service.preview("c.1", "app", { draft: edited, version: "v1" });
  const result = await service.apply("c.1", "app", {
    draft: edited,
    version: "v1",
    confirmed: false,
  });
  expect(preview.statements).toHaveLength(1);
  expect(result.applied).toEqual(preview.statements);
  expect(ran).toEqual([{ statements: preview.statements, atomic: false }]);
  expect(invalidated).toEqual(["c.1/app"]);
});

test("rejects apply when the version changed", async () => {
  const draft = { ...draftOf(current), comment: "hello" };
  current = designOf("v2");
  await expect(
    service.apply("c.1", "app", { draft, version: "v1", confirmed: true }),
  ).rejects.toMatchObject({ code: "stale_design" });
  expect(ran).toEqual([]);
});

test("requires confirmation for destructive drafts, returning the statements", async () => {
  const draft = dropBody();
  const error = await service
    .apply("c.1", "app", { draft, version: "v1", confirmed: false })
    .catch((e: unknown) => e);
  expect(error).toBeInstanceOf(SchemaError);
  expect(error).toMatchObject({ code: "confirmation_required" });
  expect((error as SchemaError).statements?.[0]).toContain("DROP COLUMN `body`");
  expect(ran).toEqual([]);
  const result = await service.apply("c.1", "app", { draft, version: "v1", confirmed: true });
  expect(result.applied[0]).toContain("DROP COLUMN `body`");
});

test("Postgres applies in one transaction", async () => {
  engine = "postgres";
  current = { ...designOf("v1"), ref: { schema: "public", table: "notes" } };
  const draft = { ...draftOf(current), comment: "hello" };
  await service.apply("c.1", "app", { draft, version: "v1", confirmed: false });
  expect(ran[0]?.atomic).toBe(true);
});

test("an unchanged design applies nothing", async () => {
  const result = await service.apply("c.1", "app", {
    draft: draftOf(current),
    version: "v1",
    confirmed: false,
  });
  expect(result.applied).toEqual([]);
  expect(ran).toEqual([]);
});

test("ddl_failed returns applied and notRun", async () => {
  const failure = {
    error: "ddl_failed" as const,
    message: "boom",
    statement: "b",
    applied: ["a"],
    notRun: ["c"],
  };
  runError = new SchemaError("ddl_failed", "boom", null, failure);
  const draft = { ...draftOf(current), comment: "hello" };
  await expect(
    service.apply("c.1", "app", { draft, version: "v1", confirmed: false }),
  ).rejects.toMatchObject({ code: "ddl_failed", failure });
  expect(invalidated).toEqual(["c.1/app"]);
});

test("refuses every schema change on a read-only connection", async () => {
  readOnly = true;
  const draft = { ...draftOf(current), comment: "hello" };
  const attempts = [
    () => service.preview("c.1", "app", { draft, version: "v1" }),
    () => service.apply("c.1", "app", { draft, version: "v1", confirmed: true }),
    () => service.tablePreview("c.1", "app", { ref, op: { kind: "drop" } }),
    () => service.tableApply("c.1", "app", { ref, op: { kind: "drop" }, confirmed: true }),
  ];
  for (const attempt of attempts) {
    await expect(attempt()).rejects.toMatchObject({ code: "read_only" });
  }
  expect(touched).toBe(0);
  expect(ran).toEqual([]);
});

test("reads stay available on a read-only connection", async () => {
  readOnly = true;
  expect((await service.design("c.1", "app", ref)).version).toBe("v1");
});

test("a new table needs a null version, and an existing one needs a version", async () => {
  const created = newDraft(ref, [column("id", "int")]);
  await expect(
    service.preview("c.1", "app", { draft: created, version: "v1" }),
  ).rejects.toMatchObject({ code: "invalid_request" });
  await expect(
    service.preview("c.1", "app", { draft: draftOf(current), version: null }),
  ).rejects.toMatchObject({ code: "invalid_request" });
  const preview = await service.preview("c.1", "app", { draft: created, version: null });
  expect(preview.statements[0]).toContain("CREATE TABLE `notes`");
});

test("truncate and drop need confirmation; rename does not", async () => {
  await expect(
    service.tableApply("c.1", "app", { ref, op: { kind: "truncate" } }),
  ).rejects.toMatchObject({
    code: "confirmation_required",
    statements: ["TRUNCATE TABLE `notes`"],
  });
  await expect(
    service.tableApply("c.1", "app", { ref, op: { kind: "drop" }, confirmed: false }),
  ).rejects.toMatchObject({ code: "confirmation_required" });
  expect(ran).toEqual([]);
  await service.tableApply("c.1", "app", { ref, op: { kind: "rename", to: "memos" } });
  await service.tableApply("c.1", "app", { ref, op: { kind: "drop" }, confirmed: true });
  expect(ran.map((r) => r.statements)).toEqual([
    ["RENAME TABLE `notes` TO `memos`"],
    ["DROP TABLE `notes`"],
  ]);
  expect(ran.every((r) => !r.atomic)).toBe(true);
  expect(invalidated).toEqual(["c.1/app", "c.1/app"]);
});

test("MySQL table ops stay in the URL's database whatever schema the ref names", async () => {
  const other = { schema: "billing", table: "notes" };
  const preview = await service.tablePreview("c.1", "app", { ref: other, op: { kind: "drop" } });
  expect(preview.statements).toEqual(["DROP TABLE `notes`"]);
  await service.tableApply("c.1", "app", {
    ref: other,
    op: { kind: "rename", to: "memos" },
  });
  expect(ran.map((r) => r.statements)).toEqual([["RENAME TABLE `notes` TO `memos`"]]);
});
