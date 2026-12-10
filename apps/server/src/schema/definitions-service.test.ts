import { beforeEach, describe, expect, test } from "bun:test";
import type {
  EngineId,
  QueryRequest,
  RoutineDetails,
  RoutineRef,
  RoutineRunRequest,
  SchemaOverview,
  ViewDetails,
} from "@dpilot/shared";
import type { ConnectionConfig } from "../connections/types.ts";
import { DataError } from "../engines/types.ts";
import { createQueryService } from "../query/service.ts";
import type { QueryService } from "../query/types.ts";
import { openStore } from "../store/database.ts";
import { createHistoryStore } from "../store/history.ts";
import { FakeSession } from "../testing/fake-session.ts";
import { createDefinitionsService, type DefinitionsHost } from "./definitions-service.ts";
import type { LiteralMode } from "./literals.ts";
import { type DefinitionGuard, type SchemaAdapter, SchemaError } from "./types.ts";

const RUN_ID = "00000000-0000-4000-8000-000000000001";
const TAB = "00000000-0000-4000-8000-0000000000aa";

function routineOf(ref: RoutineRef, extra: Partial<RoutineDetails> = {}): RoutineDetails {
  return {
    ref,
    params: [],
    returns: null,
    returnsSet: false,
    returnColumns: null,
    language: "sql",
    security: "invoker",
    deterministic: null,
    volatility: null,
    dataAccess: null,
    comment: "",
    owner: "app",
    definition: "CREATE ...",
    definitionNote: null,
    trigger: false,
    managedTrigger: false,
    version: "v1",
    ...extra,
  };
}

function viewOf(materialized: boolean, version = "v1"): ViewDetails {
  return {
    ref: { schema: "public", table: "mv" },
    materialized,
    populated: materialized ? true : null,
    canRefreshConcurrently: false,
    columns: [],
    definition: "CREATE VIEW ...",
    generated: true,
    dependencies: null,
    version,
  };
}

let engine: EngineId;
let readOnly: boolean;
let literal: LiteralMode;
let routines: RoutineDetails[];
let identities: string[];
let view: ViewDetails | null;
let touched: number;
let routineReads: RoutineRef[];
let applied: { statements: string[]; atomic: boolean; guard: DefinitionGuard | null }[];
let applyError: SchemaError | null;
let invalidated: string[];
let requests: QueryRequest[];
let session: FakeSession;
let clock: number;
let overviewReads: string[];
let summaryReads: string[];
let invalidateListeners: ((target: string, db: string) => void)[];
let forgetListeners: ((target: string) => void)[];

function overviewOf(db: string, schema: string | null): SchemaOverview {
  const version = `v${overviewReads.length}`;
  return { db, schema, serverVersion: "17", tables: [], foreignKeys: [], version };
}

const adapter: SchemaAdapter = {
  design: async () => {
    throw new Error("not used");
  },
  ddl: async () => "",
  options: async () => {
    throw new Error("not used");
  },
  literalMode: async () => {
    touched++;
    return literal;
  },
  run: async () => {
    throw new Error("definitions never use run");
  },
  userTypes: async () => new Set(),
  functionUsers: async () => 0,
  managedFunctionNames: async () => new Set<string>(),
  routine: async (_db, ref) => {
    touched++;
    routineReads.push(ref);
    const found = routines.find(
      (r) =>
        r.ref.kind === ref.kind &&
        r.ref.name === ref.name &&
        (ref.args === null || r.ref.args === ref.args),
    );
    if (found === undefined) throw new SchemaError("not_found", "No such routine.");
    return found;
  },
  view: async () => {
    touched++;
    if (view === null) throw new SchemaError("not_found", "No such view.");
    return view;
  },
  routineIdentities: async () => {
    touched++;
    return identities;
  },
  runDefinition: async (_db, statements, atomic, guard) => {
    touched++;
    applied.push({ statements, atomic, guard });
    if (applyError) throw applyError;
    return { applied: statements };
  },
  overview: async (db, schema) => {
    overviewReads.push(`${db}/${schema}`);
    return overviewOf(db, schema);
  },
  routinesSummary: async (db, schema, bodies) => {
    summaryReads.push(`${db}/${schema}/${bodies}`);
    return { views: [], routines: [] };
  },
  closeDatabase: async () => {},
  close: async () => {},
};

const configOf = (): ConnectionConfig => ({
  engine,
  host: "127.0.0.1",
  port: 5432,
  username: "app",
  password: "pw",
  database: "app",
  tls: { mode: "off", ca: null },
  readOnly,
});

const host: DefinitionsHost = {
  schema: (_target, use) => use(adapter, { managed: false, readOnly }, engine),
  invalidate: (target, db) => {
    invalidated.push(`${target}/${db}`);
    for (const listener of invalidateListeners) listener(target, db);
  },
  onInvalidate: (listener) => {
    invalidateListeners.push(listener);
  },
  onForget: (listener) => {
    forgetListeners.push(listener);
  },
  forgetDatabase: async () => {},
  resolve: async () => ({ config: configOf(), ctx: { managed: false, readOnly } }),
};

/** The real query service on a fake session, recording what it was asked to run. */
function recordingQuery(): QueryService {
  const real = createQueryService({
    resolve: async () => ({ config: configOf(), ctx: { managed: false, readOnly } }),
    sessions: async () => session,
    history: createHistoryStore(openStore(":memory:")),
    now: () => 1_000,
  });
  return {
    ...real,
    run: (target, request) => {
      requests.push(request);
      return real.run(target, request);
    },
  };
}

let service: ReturnType<typeof createDefinitionsService>;

beforeEach(() => {
  engine = "postgres";
  readOnly = false;
  literal = { dialect: "postgres", standardStrings: true };
  routines = [];
  identities = [];
  view = null;
  touched = 0;
  routineReads = [];
  applied = [];
  applyError = null;
  invalidated = [];
  requests = [];
  session = new FakeSession();
  clock = 1_000;
  overviewReads = [];
  summaryReads = [];
  invalidateListeners = [];
  forgetListeners = [];
  service = createDefinitionsService(host, recordingQuery(), { now: () => clock });
});

const pgPrice = () =>
  routineOf(
    { schema: "public", kind: "function", name: "price", args: "qty integer" },
    { params: [{ name: "qty", mode: "in", type: "integer", default: null }], returns: "numeric" },
  );

const mysqlProc = () =>
  routineOf(
    { schema: null, kind: "procedure", name: "bump", args: null },
    {
      params: [
        { name: "a", mode: "in", type: "int", default: null },
        { name: "c", mode: "inout", type: "int", default: null },
      ],
    },
  );

function useMysql(backslashEscapes = true): void {
  engine = "mysql";
  literal = { dialect: "mysql", backslashEscapes };
}

/** A run request; `statements` are the ones the form showed. */
const runOf = (
  routine: RoutineRef,
  values: RoutineRunRequest["values"],
  statements: string[],
): RoutineRunRequest => ({ routine, values, runId: RUN_ID, tab: TAB, maxRows: 500, statements });

describe("routine statement and run", () => {
  test("routine statement and run use identical text", async () => {
    routines = [pgPrice()];
    identities = ["qty integer", "qty integer, note text"];
    const ref = { schema: "public", kind: "function" as const, name: "price", args: "qty integer" };
    const values = [{ kind: "value" as const, text: "5" }];
    const { statements } = await service.routineStatement("c.1", "app", { routine: ref, values });
    expect(statements).toEqual([`SELECT "public"."price"('5'::integer) AS result`]);
    const run = await service.routineRun("c.1", "app", runOf(ref, values, statements));
    expect(run.runId).toBe(RUN_ID);
    expect(requests).toEqual([
      {
        runId: RUN_ID,
        sql: statements.join(";\n"),
        database: "app",
        tab: TAB,
        maxRows: 500,
        confirmed: true,
      },
    ]);
    expect(session.executed).toEqual(statements);

    useMysql();
    routines = [mysqlProc()];
    session = new FakeSession();
    service = createDefinitionsService(host, recordingQuery());
    const mysqlRef = { schema: null, kind: "procedure" as const, name: "bump", args: null };
    const both = [
      { kind: "value" as const, text: "1" },
      { kind: "value" as const, text: "2" },
    ];
    const built = await service.routineStatement("c.1", "app", { routine: mysqlRef, values: both });
    expect(built.statements).toEqual([
      "SET @dpilot_out_1 = '2'",
      "CALL `app`.`bump`('1', @dpilot_out_1)",
      "SELECT @dpilot_out_1 AS `c`",
    ]);
    await service.routineRun("c.1", "app", runOf(mysqlRef, both, built.statements));
    expect(requests.at(-1)?.sql).toBe(built.statements.join(";\n"));
    expect(session.executed).toEqual(built.statements);
  });

  test("refuses a run whose statements differ from the ones shown, running nothing", async () => {
    routines = [pgPrice()];
    identities = ["qty integer"];
    const ref = { schema: "public", kind: "function" as const, name: "price", args: "qty integer" };
    const values = [{ kind: "value" as const, text: "5" }];
    // The routine was replaced after the preview: its parameter is now numeric.
    const shown = [`SELECT "public"."price"('5'::integer) AS result`];
    routines = [
      routineOf(ref, { params: [{ name: "qty", mode: "in", type: "numeric", default: null }] }),
    ];
    const run = runOf(ref, values, shown);
    const failure = await service.routineRun("c.1", "app", run).catch((e) => e);
    expect(failure).toBeInstanceOf(SchemaError);
    expect(failure.code).toBe("stale_design");
    expect(failure.message).toBe(
      "This routine changed since the statement was shown. Review it and run again.",
    );
    expect(requests).toEqual([]);
    expect(session.executed).toEqual([]);
  });

  test("a run that can write drops the database's overview and summary", async () => {
    const proc = { schema: "public", kind: "procedure" as const, name: "touch", args: "" };
    const fn = { schema: "public", kind: "function" as const, name: "one", args: "" };
    routines = [routineOf(proc), routineOf(fn, { returns: "integer" })];
    identities = [""];
    await service.routineRun("c.1", "app", runOf(proc, [], ['CALL "public"."touch"()']));
    expect(invalidated).toEqual(["c.1/app"]);
    const select = ['SELECT "public"."one"() AS result'];
    await service.routineRun("c.1", "app", runOf(fn, [], select));
    expect(invalidated).toEqual(["c.1/app", "c.1/app"]);
    // A cached overview is read again after the run.
    await service.overview("c.1", "app", "public");
    await service.routineRun("c.1", "app", runOf(proc, [], ['CALL "public"."touch"()']));
    await service.overview("c.1", "app", "public");
    expect(overviewReads).toEqual(["app/public", "app/public"]);

    // A function on a read-only connection runs rolled back, so nothing is dropped.
    readOnly = true;
    invalidated = [];
    await service.routineRun("c.1", "app", runOf(fn, [], select));
    expect(invalidated).toEqual([]);
    // Nor when the run is refused.
    readOnly = false;
    await service.routineRun("c.1", "app", runOf(fn, [], ["SELECT 2"])).catch(() => null);
    expect(invalidated).toEqual([]);
  });

  test("uses the catalog's identity arguments and refuses an unknown overload", async () => {
    routines = [pgPrice()];
    identities = ["qty integer"];
    const ref = { schema: null, kind: "function" as const, name: "price", args: null };
    const values = [{ kind: "value" as const, text: "5" }];
    await service.routineStatement("c.1", "app", { routine: ref, values });
    expect(routineReads.at(-1)).toEqual({ ...ref, schema: "public", args: "qty integer" });

    identities = ["qty integer", "qty bigint"];
    await expect(
      service.routineStatement("c.1", "app", { routine: ref, values }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    const unknown = { ...ref, args: "qty integer) ; DROP TABLE t --" };
    await expect(
      service.routineStatement("c.1", "app", { routine: unknown, values }),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  test("run of a trigger function is refused with invalid_request", async () => {
    const ref = { schema: "public", kind: "function" as const, name: "audit", args: "" };
    routines = [routineOf(ref, { returns: "trigger", trigger: true })];
    identities = [""];
    const run = runOf(ref, [], ['SELECT "public"."audit"() AS result']);
    const failure = await service.routineRun("c.1", "app", run).catch((e) => e);
    expect(failure).toBeInstanceOf(SchemaError);
    expect(failure.code).toBe("invalid_request");
    await expect(
      service.routineStatement("c.1", "app", { routine: ref, values: [] }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    expect(requests).toEqual([]);
  });

  test("refuses a value the query splitter would read differently from the server", async () => {
    useMysql(false);
    routines = [mysqlProc()];
    const ref = { schema: null, kind: "procedure" as const, name: "bump", args: null };
    const values = [
      { kind: "value" as const, text: "1" },
      { kind: "value" as const, text: "\\'; DROP TABLE t; -- " },
    ];
    const run = runOf(ref, values, ["CALL `app`.`bump`('1', @dpilot_out_1)"]);
    await expect(service.routineRun("c.1", "app", run)).rejects.toMatchObject({
      code: "invalid_request",
    });
    await expect(
      service.routineStatement("c.1", "app", { routine: ref, values }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    expect(session.executed).toEqual([]);
  });

  test("refresh runs REFRESH through the query runner with 1000 rows", async () => {
    view = viewOf(true);
    const run = await service.viewRefresh("c.1", "app", {
      ref: { schema: null, table: "mv" },
      concurrently: true,
      runId: RUN_ID,
      tab: TAB,
    });
    expect(run.stopped).toBeNull();
    expect(requests).toEqual([
      {
        runId: RUN_ID,
        sql: 'REFRESH MATERIALIZED VIEW CONCURRENTLY "public"."mv"',
        database: "app",
        tab: TAB,
        maxRows: 1000,
        confirmed: true,
      },
    ]);

    view = viewOf(false);
    await expect(
      service.viewRefresh("c.1", "app", {
        ref: { schema: "public", table: "mv" },
        concurrently: false,
        runId: RUN_ID,
        tab: TAB,
      }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    useMysql();
    await expect(
      service.viewRefresh("c.1", "app", {
        ref: { schema: null, table: "mv" },
        concurrently: false,
        runId: RUN_ID,
        tab: TAB,
      }),
    ).rejects.toMatchObject({ code: "unsupported" });
    expect(requests).toHaveLength(1);
  });
});

describe("read-only connections", () => {
  test("enforces every read-only rule", async () => {
    readOnly = true;
    useMysql();
    routines = [mysqlProc()];
    const proc = { schema: null, kind: "procedure" as const, name: "bump", args: null };
    const values = [
      { kind: "value" as const, text: "1" },
      { kind: "value" as const, text: "2" },
    ];
    const procRun = runOf(proc, values, [
      "SET @dpilot_out_1 = '2'",
      "CALL `app`.`bump`('1', @dpilot_out_1)",
      "SELECT @dpilot_out_1 AS `c`",
    ]);
    const refused = await service.routineRun("c.1", "app", procRun).catch((e) => e);
    expect(refused).toBeInstanceOf(DataError);
    expect(refused.code).toBe("read_only");
    expect(requests).toEqual([]);

    const fnRef = { schema: null, kind: "function" as const, name: "one", args: null };
    routines = [routineOf(fnRef, { returns: "int" })];
    const run = await service.routineRun(
      "c.1",
      "app",
      runOf(fnRef, [], ["SELECT `app`.`one`() AS `result`"]),
    );
    expect(run.stopped).toBeNull();
    expect(session.executed).toEqual([
      "START TRANSACTION READ ONLY",
      "SELECT `app`.`one`() AS `result`",
      "ROLLBACK",
    ]);

    engine = "postgres";
    literal = { dialect: "postgres", standardStrings: true };
    view = viewOf(true);
    touched = 0;
    const refresh = await service
      .viewRefresh("c.1", "app", {
        ref: { schema: "public", table: "mv" },
        concurrently: false,
        runId: RUN_ID,
        tab: TAB,
      })
      .catch((e) => e);
    expect(refresh).toBeInstanceOf(DataError);
    expect(refresh.code).toBe("read_only");
    expect(touched).toBe(0);

    const create = {
      op: "create" as const,
      kind: "view" as const,
      schema: "public",
      name: null,
      args: null,
      text: "CREATE VIEW public.v AS SELECT 1",
      version: null,
      confirmed: true,
    };
    for (const attempt of [
      service.definitionPreview("c.1", "app", create),
      service.definitionApply("c.1", "app", create),
    ]) {
      const failure = await attempt.catch((e) => e);
      expect(failure).toBeInstanceOf(SchemaError);
      expect(failure.code).toBe("read_only");
    }
    expect(touched).toBe(0);
    expect(applied).toEqual([]);
    expect(requests).toHaveLength(1);
  });
});

const replaceView = (version: string) => ({
  op: "replace" as const,
  kind: "view" as const,
  schema: "public",
  name: "v",
  args: null,
  text: "CREATE VIEW public.v AS SELECT 2",
  version,
  confirmed: false,
});

describe("definition preview and apply", () => {
  test("preview and apply build the same statements", async () => {
    view = viewOf(false);
    const preview = await service.definitionPreview("c.1", "app", replaceView("v1"));
    expect(preview).toEqual({
      statements: ["CREATE OR REPLACE VIEW public.v AS SELECT 2"],
      warnings: [],
      destructive: false,
      destructiveReasons: [],
    });
    expect(await service.definitionApply("c.1", "app", replaceView("v1"))).toEqual({
      applied: preview.statements,
    });
    expect(applied).toEqual([{ statements: preview.statements, atomic: false, guard: null }]);
  });

  test("replace rejects a stale version with 409 stale_design and runs nothing", async () => {
    view = viewOf(false, "v2");
    for (const attempt of [
      service.definitionPreview("c.1", "app", replaceView("v1")),
      service.definitionApply("c.1", "app", { ...replaceView("v1"), confirmed: true }),
    ]) {
      const failure = await attempt.catch((e) => e);
      expect(failure).toBeInstanceOf(SchemaError);
      expect(failure.code).toBe("stale_design");
    }
    expect(applied).toEqual([]);
    expect(invalidated).toEqual([]);
  });

  test("destructive replace needs confirmation and returns the statements", async () => {
    useMysql();
    routines = [mysqlProc()];
    const request = {
      op: "replace" as const,
      kind: "procedure" as const,
      schema: null,
      name: "bump",
      args: null,
      text: "CREATE PROCEDURE bump(IN a INT, INOUT c INT) SET c = c + a",
      version: "v1",
      confirmed: false,
    };
    const statements = [
      "DROP PROCEDURE `bump`",
      "CREATE PROCEDURE bump(IN a INT, INOUT c INT) SET c = c + a",
    ];
    const preview = await service.definitionPreview("c.1", "app", request);
    expect(preview.statements).toEqual(statements);
    expect(preview.destructive).toBe(true);
    const failure = await service.definitionApply("c.1", "app", request).catch((e) => e);
    expect(failure).toBeInstanceOf(SchemaError);
    expect(failure.code).toBe("confirmation_required");
    expect(failure.statements).toEqual(statements);
    expect(applied).toEqual([]);
    const result = await service.definitionApply("c.1", "app", { ...request, confirmed: true });
    expect(result).toEqual({ applied: statements });
    expect(applied).toEqual([{ statements, atomic: false, guard: null }]);
  });

  test("a PostgreSQL routine replace is guarded by the catalog's arguments", async () => {
    routines = [pgPrice()];
    identities = ["qty integer"];
    const request = {
      op: "replace" as const,
      kind: "function" as const,
      schema: "public",
      name: "price",
      args: "qty integer",
      text: "CREATE FUNCTION public.price(qty integer) RETURNS numeric LANGUAGE sql AS 'SELECT 1'",
      version: "v1",
      confirmed: false,
    };
    await service.definitionApply("c.1", "app", request);
    expect(applied[0]?.guard).toEqual({
      schema: "public",
      kind: "function",
      name: "price",
      args: "qty integer",
    });
    expect(applied[0]?.atomic).toBe(false);
    await expect(
      service.definitionApply("c.1", "app", { ...request, args: "qty bigint" }),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      service.definitionApply("c.1", "app", { ...request, args: null }),
    ).rejects.toMatchObject({ code: "invalid_request" });
    expect(applied).toHaveLength(1);
  });

  test("a PostgreSQL routine drop names the catalog overload and refuses null args", async () => {
    identities = ["qty integer", "qty integer, note text"];
    const ref = { schema: "public", kind: "function" as const, name: "price" };
    routines = identities.map((args) => routineOf({ ...ref, args }));
    const drop = {
      op: "drop" as const,
      kind: "function" as const,
      schema: "public",
      name: "price",
      args: "qty integer, note text",
      text: null,
      version: null,
      confirmed: true,
    };
    expect(await service.definitionApply("c.1", "app", drop)).toEqual({
      applied: ['DROP FUNCTION "public"."price"(qty integer, note text)'],
    });
    const failure = await service
      .definitionApply("c.1", "app", { ...drop, args: null })
      .catch((e) => e);
    expect(failure).toBeInstanceOf(SchemaError);
    expect(failure.code).toBe("invalid_request");
    await expect(
      service.definitionApply("c.1", "app", { ...drop, args: "integer); DROP TABLE t; --" }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(applied).toHaveLength(1);
  });

  test("refuses replacing or dropping a trigger function Dpilot manages", async () => {
    const ref = { schema: "public", kind: "function" as const, name: "dpilot_trg_x", args: "" };
    routines = [routineOf(ref, { returns: "trigger", trigger: true, managedTrigger: true })];
    identities = [""];
    const replace = {
      op: "replace" as const,
      kind: "function" as const,
      schema: "public",
      name: "dpilot_trg_x",
      args: "",
      text:
        "CREATE OR REPLACE FUNCTION public.dpilot_trg_x() RETURNS trigger " +
        "LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$",
      version: "v1",
      confirmed: true,
    };
    const drop = { ...replace, op: "drop" as const, text: null, version: null };
    const message =
      "Dpilot manages this function for a trigger. Change it from the table's Triggers tab.";
    for (const request of [replace, drop]) {
      await expect(service.definitionPreview("c.1", "app", request)).rejects.toMatchObject({
        code: "invalid_request",
        message,
      });
      await expect(service.definitionApply("c.1", "app", request)).rejects.toMatchObject({
        code: "invalid_request",
        message,
      });
    }
    expect(applied).toEqual([]);

    // A trigger function Dpilot doesn't manage can still be dropped here.
    routines = [routineOf(ref, { returns: "trigger", trigger: true })];
    expect(await service.definitionApply("c.1", "app", drop)).toEqual({
      applied: ['DROP FUNCTION "public"."dpilot_trg_x"()'],
    });
  });

  test("checks the definition with the session's literal mode", async () => {
    useMysql(false);
    const create = {
      op: "create" as const,
      kind: "view" as const,
      schema: null,
      name: null,
      args: null,
      text: "CREATE VIEW v AS SELECT 'a\\nb' AS x",
      version: null,
      confirmed: false,
    };
    await expect(service.definitionPreview("c.1", "app", create)).rejects.toMatchObject({
      code: "invalid_request",
      message: expect.stringContaining("NO_BACKSLASH_ESCAPES"),
    });
    literal = { dialect: "mysql", backslashEscapes: true };
    expect((await service.definitionPreview("c.1", "app", create)).statements).toEqual([
      "CREATE VIEW v AS SELECT 'a\\nb' AS x",
    ]);

    engine = "postgres";
    literal = { dialect: "postgres", standardStrings: false };
    const pgCreate = { ...create, schema: "public", text: "CREATE VIEW public.v AS SELECT 'a\\b'" };
    await expect(service.definitionPreview("c.1", "app", pgCreate)).rejects.toMatchObject({
      code: "invalid_request",
      message: expect.stringContaining("standard_conforming_strings"),
    });
  });

  test("a create can't replace an existing object", async () => {
    const create = {
      op: "create" as const,
      kind: "view" as const,
      schema: "public",
      name: null,
      args: null,
      text: "CREATE OR REPLACE VIEW public.v AS SELECT 1",
      version: null,
      confirmed: false,
    };
    await expect(service.definitionPreview("c.1", "app", create)).rejects.toMatchObject({
      code: "invalid_request",
    });
  });

  test("apply invalidates object lists, completion and overview caches", async () => {
    view = viewOf(false);
    await service.definitionApply("c.1", "app", replaceView("v1"));
    expect(invalidated).toEqual(["c.1/app"]);
    applyError = new SchemaError("ddl_failed", "boom");
    await expect(service.definitionApply("c.1", "app", replaceView("v1"))).rejects.toBe(
      applyError,
    );
    expect(invalidated).toEqual(["c.1/app", "c.1/app"]);
  });
});

describe("overview cache", () => {
  test("keeps the overview for 30 s per target, database and schema", async () => {
    const first = await service.overview("c.1", "app", null);
    expect(first.schema).toBe("public");
    expect(await service.overview("c.1", "app", "public")).toEqual(first);
    await service.overview("c.1", "app", "sales");
    await service.overview("c.1", "other", null);
    await service.overview("c.2", "app", null);
    expect(overviewReads).toEqual(["app/public", "app/sales", "other/public", "app/public"]);
    clock += 29_999;
    await service.overview("c.1", "app", null);
    expect(overviewReads).toHaveLength(4);
    clock += 1;
    const later = await service.overview("c.1", "app", null);
    expect(overviewReads).toHaveLength(5);
    expect(later.version).not.toBe(first.version);
  });

  test("an apply drops the database's overview and summary", async () => {
    await service.overview("c.1", "app", null);
    await service.overview("c.1", "app", "sales");
    await service.overview("c.1", "other", null);
    await service.routinesSummary("c.1", "app", null, false);
    await service.routinesSummary("c.1", "app", null, true);
    await service.routinesSummary("c.1", "app", null, false);
    expect(summaryReads).toEqual(["app/public/false", "app/public/true"]);
    view = viewOf(false);
    await service.definitionApply("c.1", "app", replaceView("v1"));
    await service.overview("c.1", "app", null);
    await service.overview("c.1", "app", "sales");
    await service.overview("c.1", "other", null);
    await service.routinesSummary("c.1", "app", null, false);
    expect(overviewReads).toEqual([
      "app/public",
      "app/sales",
      "other/public",
      "app/public",
      "app/sales",
    ]);
    expect(summaryReads).toHaveLength(3);
  });

  test("forgetting a target drops its overviews", async () => {
    await service.overview("c.1", "app", null);
    for (const listener of forgetListeners) listener("c.1");
    await service.overview("c.1", "app", null);
    expect(overviewReads).toHaveLength(2);
  });

  test("a failed read isn't cached", async () => {
    const original = adapter.overview;
    adapter.overview = async () => {
      throw new SchemaError("unsupported", "Too big.");
    };
    try {
      await expect(service.overview("c.1", "app", null)).rejects.toMatchObject({
        code: "unsupported",
      });
    } finally {
      adapter.overview = original;
    }
    await service.overview("c.1", "app", null);
    expect(overviewReads).toEqual(["app/public"]);
  });

  test("a MySQL overview has no schema", async () => {
    useMysql();
    expect((await service.overview("c.1", "app", null)).schema).toBeNull();
    await expect(service.overview("c.1", "app", "x")).rejects.toMatchObject({
      code: "invalid_request",
    });
  });
});
