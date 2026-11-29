import { expect, test } from "bun:test";
import type { DesignApplyRequest } from "@dpilot/shared";
import { buildContainerSpec } from "../instances/engine-specs.ts";
import type { SchemaService } from "../schema/service.ts";
import { SchemaError } from "../schema/types.ts";
import { authedHeaders, buildTestApp } from "../testing/build-app.ts";
import { column, draftOf, newDraft } from "../testing/schema-fixtures.ts";

const JSON_HEADERS = {
  ...authedHeaders,
  origin: `http://${authedHeaders.host}`,
  "content-type": "application/json",
};
const REF = { schema: "public", table: "notes" };

const triggerBody = (op: "create" | "replace" | "drop") => ({
  ref: REF,
  op,
  trigger: {
    name: "audit",
    timing: "after",
    events: ["insert"],
    level: "row",
    when: null,
    body: "BEGIN RETURN NEW; END",
  },
  originalName: null,
  version: null,
});

function setup(overrides: Parameters<typeof buildTestApp>[0] = {}) {
  const ctx = buildTestApp(overrides);
  ctx.engine.addContainer({
    name: "dpilot-orders",
    spec: buildContainerSpec({
      name: "orders",
      engine: "postgres",
      version: "17",
      port: 5432,
      password: "pw",
      database: null,
    }),
    state: "running",
    health: "healthy",
    exitCode: 0,
  });
  const post = (path: string, body: unknown, target = "s.orders") =>
    ctx.app.request(`/api/c/${target}${path}`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
    });
  return { ...ctx, post };
}

const failing = (error: SchemaError): SchemaService => {
  const reject = () => Promise.reject(error);
  return {
    design: reject,
    ddl: reject,
    options: reject,
    preview: reject,
    apply: reject,
    tablePreview: reject,
    tableApply: reject,
    databasePreview: reject,
    databaseApply: reject,
    schemaPreview: reject,
    schemaApply: reject,
    triggerPreview: reject,
    triggerApply: reject,
  };
};

const applyBody = (): DesignApplyRequest => ({
  draft: newDraft(REF, [column("id", "int")]),
  version: null,
  confirmed: false,
});

test("table operations preview and apply through the routes", async () => {
  const { post, sql } = setup();
  const preview = await post("/db/app/table/preview", {
    ref: REF,
    op: { kind: "rename", to: "memos" },
  });
  expect(preview.status).toBe(200);
  expect(await preview.json()).toMatchObject({
    statements: ['ALTER TABLE "public"."notes" RENAME TO "memos"'],
    destructive: false,
  });
  const applied = await post("/db/app/table/apply", { ref: REF, op: { kind: "drop" } });
  expect(applied.status).toBe(409);
  expect(await applied.json()).toMatchObject({
    error: "confirmation_required",
    statements: ['DROP TABLE "public"."notes"'],
  });
  expect(sql.calls.some((call) => /DROP TABLE/.test(call.text))).toBe(false);
  const confirmed = await post("/db/app/table/apply", {
    ref: REF,
    op: { kind: "drop" },
    confirmed: true,
  });
  expect(confirmed.status).toBe(200);
  expect(await confirmed.json()).toEqual({ applied: ['DROP TABLE "public"."notes"'] });
  expect(sql.calls.map((call) => call.text)).toContain('DROP TABLE "public"."notes"');
});

test("apply invalidates the table meta cache", async () => {
  const { app, post, sql } = setup();
  sql.respond(/relkind/, [{ kind: "r" }]);
  sql.respond(/format_type/, [
    {
      defaultValue: null,
      generated: "",
      identity: "",
      name: "id",
      type: "integer",
      typname: "int4",
      category: "N",
      nullable: false,
    },
  ]);
  sql.respond(/indisunique/, [{ indexId: 1, column: "id" }]);
  const readTable = () =>
    app.request("/api/c/s.orders/db/app/table?schema=public&table=notes", {
      headers: authedHeaders,
    });
  const reads = () => sql.calls.filter((call) => /relkind/.test(call.text)).length;
  await readTable();
  await readTable();
  expect(reads()).toBe(1);
  await post("/db/app/table/apply", { ref: REF, op: { kind: "rename", to: "memos" } });
  await readTable();
  expect(reads()).toBe(2);
});

test("validates bodies, queries and path parameters", async () => {
  const { app, post } = setup();
  const bad = await post("/db/app/table/apply", { ref: REF, op: { kind: "explode" } });
  expect(bad.status).toBe(400);
  const extra = await post("/db/app/design/preview", { ...applyBody(), extra: 1 });
  expect(extra.status).toBe(400);
  const noTable = await app.request("/api/c/s.orders/db/app/design?schema=public", {
    headers: authedHeaders,
  });
  expect(noTable.status).toBe(400);
});

test("refuses every mutating route on a read-only connection before touching the database", async () => {
  const { app, post, sql } = setup();
  const created = await app.request("/api/connections", {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({
      label: "Prod",
      engine: "postgres",
      host: "db.example.com",
      port: 5432,
      username: "app",
      password: "pw",
      readOnly: true,
      tls: { mode: "off", ca: null },
    }),
  });
  const target = `c.${((await created.json()) as { id: string }).id}`;
  const draft = { ...draftOf(designFor()), comment: "x" };
  const bodies: [string, unknown][] = [
    ["/db/app/design/preview", { draft, version: "v" }],
    ["/db/app/design/apply", { draft, version: "v", confirmed: true }],
    ["/db/app/table/preview", { ref: REF, op: { kind: "drop" } }],
    ["/db/app/table/apply", { ref: REF, op: { kind: "drop" }, confirmed: true }],
    ["/db/app/triggers/preview", triggerBody("create")],
    ["/db/app/triggers/apply", { ...triggerBody("create"), confirmed: true }],
  ];
  for (const [path, body] of bodies) {
    const res = await post(path, body, target);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "read_only" });
  }
  expect(sql.calls).toEqual([]);
});

function designFor() {
  return {
    ref: REF,
    comment: "",
    options: { engine: null, collation: null, autoIncrement: null },
    columns: [{ ...column("id", "int"), editable: true, reason: null }],
    primaryKey: null,
    indexes: [],
    checks: [],
    foreignKeys: [],
    incomingForeignKeys: [],
    triggers: [],
    version: "v",
  };
}

test("maps schema errors to their statuses", async () => {
  const cases: [SchemaError, number][] = [
    [new SchemaError("invalid_request", "bad"), 400],
    [new SchemaError("not_found", "gone"), 404],
    [new SchemaError("stale_design", "stale"), 409],
    [new SchemaError("unsupported", "view", null, null, "A view."), 409],
    [new SchemaError("confirmation_required", "sure?", ["DROP TABLE t"]), 409],
  ];
  for (const [error, status] of cases) {
    const { post } = setup({ schema: failing(error) });
    const res = await post("/db/app/design/apply", applyBody());
    expect(res.status).toBe(status);
    expect(await res.json()).toMatchObject({ error: error.code, message: error.message });
  }
});

test("ddl_failed answers 422 with the failure body", async () => {
  const failure = {
    error: "ddl_failed" as const,
    message: "relation exists",
    statement: "b",
    applied: ["a"],
    notRun: ["c"],
  };
  const { post } = setup({
    schema: failing(new SchemaError("ddl_failed", "relation exists", null, failure)),
  });
  const res = await post("/db/app/design/apply", applyBody());
  expect(res.status).toBe(422);
  expect(await res.json()).toEqual(failure);
});

test("serves the design, DDL and options reads", async () => {
  const stub = failing(new SchemaError("not_found", "x"));
  const service: SchemaService = {
    ...stub,
    design: async () => designFor(),
    ddl: async () => "CREATE TABLE notes ();\n",
    options: async () => ({
      engines: [],
      charsets: [],
      collations: [],
      types: ["int"],
      fulltextConfigs: [],
      features: {
        columnPosition: false,
        checks: true,
        renameColumn: true,
        virtualGenerated: false,
        nullsNotDistinct: false,
        dropDatabaseForce: false,
      },
    }),
  };
  const { app } = setup({ schema: service });
  const get = (path: string) =>
    app.request(`/api/c/s.orders/db/app/${path}`, { headers: authedHeaders });
  expect(await (await get("design?schema=public&table=notes")).json()).toMatchObject({
    version: "v",
  });
  expect(await (await get("design/ddl?schema=public&table=notes")).json()).toEqual({
    ddl: "CREATE TABLE notes ();\n",
  });
  expect(await (await get("schema-options")).json()).toMatchObject({ types: ["int"] });
});

test("database and schema operations preview and apply through the routes", async () => {
  const { post } = setup();
  const create = { op: { kind: "create", name: "shop", encoding: "UTF8" } };
  const full = {
    op: { ...create.op, charset: null, collation: null, locale: null },
  };
  const preview = await post("/databases/preview", full);
  expect(preview.status).toBe(200);
  expect(await preview.json()).toMatchObject({
    statements: [`CREATE DATABASE "shop" TEMPLATE template0 ENCODING 'UTF8'`],
    destructive: false,
  });
  expect((await post("/databases/preview", create)).status).toBe(400);
  const protectedDrop = {
    op: { kind: "drop", name: "template1", confirmName: "template1", force: false },
  };
  const refused = await post("/databases/apply", protectedDrop);
  expect(refused.status).toBe(400);
  const unconfirmed = await post("/databases/apply", {
    op: { kind: "drop", name: "shop", confirmName: "shop", force: false },
  });
  expect(unconfirmed.status).toBe(409);
  expect(await unconfirmed.json()).toMatchObject({ error: "confirmation_required" });
  const schemaPreview = await post("/db/app/schemas/preview", {
    op: { kind: "create", name: "sales" },
  });
  expect(schemaPreview.status).toBe(200);
  expect(await schemaPreview.json()).toMatchObject({ statements: ['CREATE SCHEMA "sales"'] });
});

test("trigger operations validate the body and reach the service", async () => {
  const seen: unknown[] = [];
  const preview = { statements: ["S"], warnings: [], destructive: false, destructiveReasons: [] };
  const service: SchemaService = {
    ...failing(new SchemaError("not_found", "x")),
    triggerPreview: async (_target, db, request) => {
      seen.push([db, request]);
      return preview;
    },
    triggerApply: async () => ({ applied: ["S"] }),
  };
  const { post } = setup({ schema: service });
  const ok = await post("/db/app/triggers/preview", triggerBody("create"));
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual(preview);
  expect(seen).toEqual([["app", triggerBody("create")]]);
  const applied = await post("/db/app/triggers/apply", { ...triggerBody("drop"), confirmed: true });
  expect(await applied.json()).toEqual({ applied: ["S"] });
  const body = triggerBody("create");
  const badTiming = { ...body, trigger: { ...body.trigger, timing: "during" } };
  const noEvents = { ...body, trigger: { ...body.trigger, events: [] } };
  const badOp = { ...body, op: "alter" };
  for (const bad of [badTiming, noEvents, badOp, { ...body, extra: 1 }]) {
    expect((await post("/db/app/triggers/preview", bad)).status).toBe(400);
  }
});
