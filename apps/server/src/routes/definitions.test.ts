import { expect, test } from "bun:test";
import { DataError } from "../engines/types.ts";
import type { DefinitionsService } from "../schema/definitions-service.ts";
import { SchemaError } from "../schema/types.ts";
import { authedHeaders, buildTestApp } from "../testing/build-app.ts";

const JSON_HEADERS = {
  ...authedHeaders,
  origin: `http://${authedHeaders.host}`,
  "content-type": "application/json",
};
const RUN_ID = "00000000-0000-4000-8000-000000000001";
const TAB = "00000000-0000-4000-8000-0000000000aa";
const RUN = { runId: RUN_ID, outcomes: [], omitted: 0, stopped: null };

function recording(failure: Error | null = null) {
  const calls: { method: string; target: string; db: string; arg: unknown }[] = [];
  const answer =
    (method: string, value: unknown) =>
    async (target: string, db: string, ...args: unknown[]) => {
      calls.push({ method, target, db, arg: args.length === 1 ? args[0] : args });
      if (failure) throw failure;
      return value;
    };
  const service = {
    view: answer("view", { view: true }),
    routine: answer("routine", { routine: true }),
    routineStatement: answer("routineStatement", { statements: ["SELECT 1"] }),
    routineRun: answer("routineRun", RUN),
    viewRefresh: answer("viewRefresh", RUN),
    definitionPreview: answer("definitionPreview", { statements: [] }),
    definitionApply: answer("definitionApply", { applied: [] }),
    overview: answer("overview", { overview: true }),
    routinesSummary: answer("routinesSummary", { views: [], routines: [] }),
  } as unknown as DefinitionsService;
  const { app } = buildTestApp({ definitions: service });
  const get = (path: string) =>
    app.request(`/api/c/s.orders/db/app${path}`, { headers: authedHeaders });
  const post = (path: string, body: unknown) =>
    app.request(`/api/c/s.orders/db/app${path}`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
    });
  return { calls, get, post };
}

const routine = { schema: "public", kind: "function", name: "price", args: "qty integer" };
const definition = {
  op: "create",
  kind: "view",
  schema: "public",
  name: null,
  args: null,
  text: "CREATE VIEW public.v AS SELECT 1",
  version: null,
  confirmed: false,
};

test("reads a view and a routine from the query string", async () => {
  const { calls, get } = recording();
  expect((await get("/view?schema=public&name=a%2Fb%20c")).status).toBe(200);
  expect((await get("/view?name=v")).status).toBe(200);
  const args = encodeURIComponent("qty integer, note text");
  expect((await get(`/routine?schema=public&kind=function&name=price&args=${args}`)).status).toBe(
    200,
  );
  expect((await get("/routine?kind=procedure&name=p")).status).toBe(200);
  expect((await get("/routine?kind=function&name=f&args=")).status).toBe(200);
  expect(calls.map((call) => call.arg)).toEqual([
    { schema: "public", table: "a/b c" },
    { schema: null, table: "v" },
    { schema: "public", kind: "function", name: "price", args: "qty integer, note text" },
    { schema: null, kind: "procedure", name: "p", args: null },
    { schema: null, kind: "function", name: "f", args: "" },
  ]);
  expect(calls.every((call) => call.target === "s.orders" && call.db === "app")).toBe(true);
});

test("reads the overview and routines summary from the query string", async () => {
  const { calls, get } = recording();
  expect(await (await get("/overview?schema=a%2Fb")).json()).toEqual({ overview: true });
  expect((await get("/overview")).status).toBe(200);
  expect((await get("/routines-summary?schema=public&bodies=true")).status).toBe(200);
  expect((await get("/routines-summary")).status).toBe(200);
  expect((await get("/overview?schema=s&extra=1")).status).toBe(400);
  expect((await get("/routines-summary?bodies=yes")).status).toBe(400);
  expect(calls.map((call) => [call.method, call.arg])).toEqual([
    ["overview", "a/b"],
    ["overview", null],
    ["routinesSummary", ["public", true]],
    ["routinesSummary", [null, false]],
  ]);
});

test("refuses malformed queries and bodies with 400", async () => {
  const { calls, get, post } = recording();
  expect((await get("/routine?kind=trigger&name=p")).status).toBe(400);
  expect((await get("/view?name=v&extra=1")).status).toBe(400);
  expect((await post("/routine/statement", { routine, values: [], extra: 1 })).status).toBe(400);
  const tooMany = Array.from({ length: 101 }, () => ({ kind: "null" }));
  expect((await post("/routine/statement", { routine, values: tooMany })).status).toBe(400);
  expect(
    (await post("/view/refresh", { ref: { schema: null, table: "mv" }, concurrently: false }))
      .status,
  ).toBe(400);
  expect((await post("/definitions/preview", { ...definition, text: null })).status).toBe(400);
  expect(calls).toEqual([]);
});

test("posts statement, run, refresh, preview and apply to the service", async () => {
  const { calls, post } = recording();
  const statement = await post("/routine/statement", { routine, values: [{ kind: "null" }] });
  expect(await statement.json()).toEqual({ statements: ["SELECT 1"] });
  const run = {
    routine,
    values: [],
    runId: RUN_ID,
    tab: TAB,
    maxRows: 100,
    statements: ["SELECT 1"],
  };
  expect(await (await post("/routine/run", run)).json()).toEqual(RUN);
  const refresh = {
    ref: { schema: "public", table: "mv" },
    concurrently: true,
    runId: RUN_ID,
    tab: TAB,
  };
  expect((await post("/view/refresh", refresh)).status).toBe(200);
  expect((await post("/definitions/preview", definition)).status).toBe(200);
  expect((await post("/definitions/apply", definition)).status).toBe(200);
  expect(calls.map((call) => [call.method, call.arg])).toEqual([
    ["routineStatement", { routine, values: [{ kind: "null" }] }],
    ["routineRun", run],
    ["viewRefresh", refresh],
    ["definitionPreview", definition],
    ["definitionApply", definition],
  ]);
});

test("maps service errors to their status codes", async () => {
  const stale = recording(new SchemaError("stale_design", "The view changed."));
  const replace = { ...definition, op: "replace", name: "v", version: "v1" };
  const response = await stale.post("/definitions/apply", replace);
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: "stale_design", message: "The view changed." });

  const readOnly = recording(new DataError("read_only", "This connection is read-only."));
  const run = {
    routine,
    values: [],
    runId: RUN_ID,
    tab: TAB,
    maxRows: 100,
    statements: ["SELECT 1"],
  };
  const refused = await readOnly.post("/routine/run", run);
  expect(refused.status).toBe(403);
  expect(await refused.json()).toMatchObject({ error: "read_only" });

  const changed = recording(new SchemaError("stale_design", "This routine changed."));
  expect((await changed.post("/routine/run", run)).status).toBe(409);
  const { statements: _, ...unshown } = run;
  expect((await changed.post("/routine/run", unshown)).status).toBe(400);

  const missing = recording(new SchemaError("not_found", "No such routine."));
  expect((await missing.get("/routine?kind=function&name=f")).status).toBe(404);
});
