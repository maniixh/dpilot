import { describe, expect, test } from "bun:test";
import type { ConnectionConfig } from "../connections/types.ts";
import type { AdapterContext, SqlClient, SqlClientFactory } from "../engines/types.ts";
import { driverError, FakeSqlFactory } from "../testing/fake-sql.ts";
import { preflightOutcome } from "./catalog.ts";
import { createMysqlSchemaAdapter } from "./mysql-schema.ts";
import { createPostgresSchemaAdapter } from "./postgres-schema.ts";
import { MANAGED_FUNCTION_COMMENT } from "./triggers.ts";
import { SchemaError } from "./types.ts";
import { definitionVersion } from "./version.ts";

const ctx: AdapterContext = { managed: false, readOnly: false };
const mysqlConfig: ConnectionConfig = {
  engine: "mysql",
  host: "127.0.0.1",
  port: 3306,
  username: "root",
  password: "pw",
  database: "app",
  tls: { mode: "off", ca: null },
  readOnly: false,
};
const pgConfig: ConnectionConfig = { ...mysqlConfig, engine: "postgres", port: 5432 };

function pgRoutineRow(extra: Record<string, unknown> = {}) {
  return {
    oid: "16400",
    name: "price",
    args: "qty integer, note text",
    returns: "numeric",
    returnsSet: false,
    trigger: false,
    language: "sql",
    securityDefiner: false,
    volatility: "s",
    comment: null,
    owner: "app",
    definition: "CREATE OR REPLACE FUNCTION public.price(qty integer, note text)\n...",
    ...extra,
  };
}

function pgParam(
  ord: number,
  name: string | null,
  mode: string,
  type: string,
  def: string | null = null,
) {
  return { ord, name, mode, type, default: def };
}

describe("PostgreSQL routines", () => {
  test("reads parameters with modes and defaults", async () => {
    const fake = new FakeSqlFactory();
    fake.respond(/FROM pg_proc p\s+JOIN pg_namespace/, [pgRoutineRow()]);
    fake.respond(/pg_get_function_arg_default/, [
      pgParam(1, "qty", "i", "integer"),
      pgParam(2, "note", "b", "text", "'x'::text"),
      pgParam(3, null, "o", "numeric"),
      pgParam(4, "rest", "v", "integer[]", "'{}'::integer[]"),
    ]);
    const adapter = createPostgresSchemaAdapter(pgConfig, fake.factory, ctx);
    const details = await adapter.routine("app", {
      schema: "public",
      kind: "function",
      name: "price",
      args: "qty integer, note text",
    });
    expect(details.ref).toEqual({
      schema: "public",
      kind: "function",
      name: "price",
      args: "qty integer, note text",
    });
    expect(details.params).toEqual([
      { name: "qty", mode: "in", type: "integer", default: null },
      { name: "note", mode: "inout", type: "text", default: "'x'::text" },
      { name: null, mode: "out", type: "numeric", default: null },
      { name: "rest", mode: "variadic", type: "integer[]", default: "'{}'::integer[]" },
    ]);
    expect(details).toMatchObject({
      returns: "numeric",
      returnsSet: false,
      returnColumns: [
        { name: "note", type: "text" },
        { name: "column3", type: "numeric" },
      ],
      language: "sql",
      security: "invoker",
      deterministic: null,
      volatility: "stable",
      dataAccess: null,
      comment: "",
      owner: "app",
      definitionNote: null,
      trigger: false,
      managedTrigger: false,
    });
    expect(details.version).toMatch(/^[0-9a-f]{64}$/);
    const call = fake.calls.find((entry) => /FROM pg_proc p\s+JOIN pg_namespace/.test(entry.text));
    expect(call?.params).toEqual(["public", "price", "f"]);
  });

  test("a TABLE function lists its columns; one OUT parameter is a plain result", async () => {
    const fake = new FakeSqlFactory();
    fake.respond(/FROM pg_proc p\s+JOIN pg_namespace/, [
      pgRoutineRow({ args: "", returns: "TABLE(a integer, b text)", returnsSet: true }),
    ]);
    fake.respond(/pg_get_function_arg_default/, [
      pgParam(1, "a", "t", "integer"),
      pgParam(2, "b", "t", "text"),
    ]);
    const adapter = createPostgresSchemaAdapter(pgConfig, fake.factory, ctx);
    const ref = { schema: "public", kind: "function" as const, name: "price", args: "" };
    const table = await adapter.routine("app", ref);
    expect(table.params).toEqual([]);
    expect(table.returnColumns).toEqual([
      { name: "a", type: "integer" },
      { name: "b", type: "text" },
    ]);

    fake.respond(/pg_get_function_arg_default/, [pgParam(1, "a", "o", "integer")]);
    fake.respond(/FROM pg_proc p\s+JOIN pg_namespace/, [pgRoutineRow({ args: "" })]);
    expect((await adapter.routine("app", ref)).returnColumns).toBeNull();
  });

  test("marks Dpilot trigger functions managed and other trigger functions trigger", async () => {
    const fake = new FakeSqlFactory();
    const adapter = createPostgresSchemaAdapter(pgConfig, fake.factory, ctx);
    const read = (name: string, comment: string | null) => {
      fake.respond(/FROM pg_proc p\s+JOIN pg_namespace/, [
        pgRoutineRow({
          name,
          args: "",
          returns: "trigger",
          trigger: true,
          language: "plpgsql",
          comment,
        }),
      ]);
      return adapter.routine("app", { schema: "public", kind: "function", name, args: "" });
    };
    const managed = await read("dpilot_trg_1a2b3c4d", MANAGED_FUNCTION_COMMENT);
    expect(managed).toMatchObject({ trigger: true, managedTrigger: true });
    const other = await read("audit", MANAGED_FUNCTION_COMMENT);
    expect(other).toMatchObject({ trigger: true, managedTrigger: false });
    const renamed = await read("dpilot_trg_1a2b3c4d", "mine now");
    expect(renamed).toMatchObject({ trigger: true, managedTrigger: false, comment: "mine now" });
  });

  test("a missing routine or overload is not_found", async () => {
    const fake = new FakeSqlFactory();
    const adapter = createPostgresSchemaAdapter(pgConfig, fake.factory, ctx);
    const ref = { schema: "public", kind: "function" as const, name: "price", args: "integer" };
    await expect(adapter.routine("app", ref)).rejects.toMatchObject({ code: "not_found" });
    fake.respond(/FROM pg_proc p\s+JOIN pg_namespace/, [pgRoutineRow({ args: "text" })]);
    await expect(adapter.routine("app", ref)).rejects.toMatchObject({ code: "not_found" });
  });

  test("a PostgreSQL view definition is generated and labelled", async () => {
    const fake = new FakeSqlFactory();
    fake.respond(/pg_get_viewdef/, [
      {
        oid: "16500",
        kind: "v",
        populated: true,
        options: ["security_barrier=true", "check_option=local"],
        definition: " SELECT id\n   FROM public.t;",
        uniqueIndex: false,
      },
    ]);
    fake.respond(/FROM pg_attribute a/, [
      { name: "id", type: "integer", nullable: true, comment: null },
    ]);
    fake.respond(/FROM pg_rewrite r\s+JOIN pg_depend d[\s\S]*JOIN pg_class c/, [
      { kind: "r", schema: "public", name: "t", args: null },
    ]);
    const adapter = createPostgresSchemaAdapter(pgConfig, fake.factory, ctx);
    const view = await adapter.view("app", { schema: "public", table: "v" });
    expect(view.definition).toBe(
      'CREATE VIEW "public"."v" WITH (security_barrier=true) AS\n' +
        " SELECT id\n   FROM public.t\n  WITH LOCAL CHECK OPTION;",
    );
    expect(view).toMatchObject({
      ref: { schema: "public", table: "v" },
      materialized: false,
      populated: null,
      canRefreshConcurrently: false,
      generated: true,
      columns: [{ name: "id", type: "integer", nullable: true, comment: "" }],
      dependencies: {
        uses: [{ kind: "table", schema: "public", name: "t", args: null }],
        usedBy: [],
      },
    });
  });

  test("a materialized view reports population and concurrent refresh", async () => {
    const fake = new FakeSqlFactory();
    const adapter = createPostgresSchemaAdapter(pgConfig, fake.factory, ctx);
    const read = (populated: boolean, uniqueIndex: boolean) => {
      fake.respond(/pg_get_viewdef/, [
        { oid: "1", kind: "m", populated, options: null, definition: " SELECT 1;", uniqueIndex },
      ]);
      return adapter.view("app", { schema: "public", table: "mv" });
    };
    const ready = await read(true, true);
    expect(ready).toMatchObject({ materialized: true, populated: true });
    expect(ready.canRefreshConcurrently).toBe(true);
    expect(ready.definition).toBe('CREATE MATERIALIZED VIEW "public"."mv" AS\n SELECT 1;');
    expect((await read(false, true)).canRefreshConcurrently).toBe(false);
    expect((await read(true, false)).canRefreshConcurrently).toBe(false);
  });

  test("a missing view is not_found", async () => {
    const adapter = createPostgresSchemaAdapter(pgConfig, new FakeSqlFactory().factory, ctx);
    const read = adapter.view("app", { schema: "public", table: "nope" });
    await expect(read).rejects.toBeInstanceOf(SchemaError);
    await expect(read).rejects.toMatchObject({ code: "not_found" });
  });

  test("routineIdentities lists each overload's identity arguments", async () => {
    const fake = new FakeSqlFactory();
    fake.respond(/pg_get_function_identity_arguments\(p\.oid\) AS args\s+FROM/, [
      { args: "integer" },
      { args: "integer, text" },
    ]);
    const adapter = createPostgresSchemaAdapter(pgConfig, fake.factory, ctx);
    expect(await adapter.routineIdentities("app", "public", "procedure", "p")).toEqual([
      "integer",
      "integer, text",
    ]);
    expect(fake.calls.at(-1)?.params).toEqual(["public", "p", "p"]);
  });
});

const pgSingle = () =>
  driverError({ errno: "42P18" }, "could not determine data type of parameter $1");
const pgMultiple = () =>
  driverError({ errno: "42601" }, "cannot insert multiple commands into a prepared statement");

describe("preflightOutcome", () => {
  test("reads the single-statement and multi-statement errors of each engine", () => {
    expect(preflightOutcome("postgres", pgSingle())).toBe("single");
    expect(preflightOutcome("postgres", pgMultiple())).toBe("multiple");
    expect(preflightOutcome("postgres", driverError({ errno: "42601" }, "syntax error"))).toBe(
      "other",
    );
    const wrongCount = driverError(
      { code: "ERR_MYSQL_WRONG_NUMBER_OF_PARAMETERS_PROVIDED" },
      "Wrong number of parameters provided",
    );
    expect(preflightOutcome("mysql", wrongCount)).toBe("single");
    const unsupported = driverError({ errno: 1295 }, "not supported in the prepared statement");
    expect(preflightOutcome("mysql", unsupported)).toBe("single");
    expect(preflightOutcome("mysql", driverError({ errno: 1064 }, "syntax"))).toBe("multiple");
    expect(preflightOutcome("mysql", driverError({ errno: 1146 }, "no such table"))).toBe("other");
    expect(preflightOutcome("mysql", new Error("plain"))).toBe("other");
    expect(preflightOutcome("mysql", "not an error")).toBe("other");
  });
});

describe("runDefinition preflight", () => {
  test("refuses several statements before running anything", async () => {
    const fake = new FakeSqlFactory();
    fake.respond(/DROP TABLE/, pgMultiple());
    const adapter = createPostgresSchemaAdapter(pgConfig, fake.factory, ctx);
    const text = "CREATE VIEW public.v AS SELECT 1; COMMIT; DROP TABLE t";
    const failure = await adapter.runDefinition("app", [text], false, null).catch((e) => e);
    expect(failure).toBeInstanceOf(SchemaError);
    expect(failure).toMatchObject({
      code: "invalid_request",
      message: "Write exactly one statement.",
    });
    expect(fake.calls).toEqual([{ database: "app", text, params: ["x"] }]);

    const mysql = new FakeSqlFactory();
    mysql.respond(/DROP TABLE/, driverError({ errno: 1064 }, "You have an error near 'DROP'"));
    const mysqlAdapter = createMysqlSchemaAdapter(mysqlConfig, mysql.factory, ctx);
    const smuggle = "CREATE PROCEDURE p() SELECT 1 AS `begin`; DROP TABLE t";
    await expect(mysqlAdapter.runDefinition("app", [smuggle], false, null)).rejects.toMatchObject({
      code: "invalid_request",
      message:
        "The server couldn't read this as exactly one statement: You have an error near 'DROP'",
    });
    expect(mysql.calls.map((call) => call.params)).toEqual([["x"]]);
  });

  test("checks every statement first, then runs them", async () => {
    const mysql = new FakeSqlFactory();
    mysql.respond(/^DROP/, driverError({ errno: 1295 }, "not supported"));
    mysql.respond(
      /^CREATE/,
      driverError({ code: "ERR_MYSQL_WRONG_NUMBER_OF_PARAMETERS_PROVIDED" }, "wrong number"),
    );
    const adapter = createMysqlSchemaAdapter(mysqlConfig, mysql.factory, ctx);
    const drop = "DROP PROCEDURE `p`";
    const create = "CREATE PROCEDURE p() SELECT 1";
    expect(await adapter.runDefinition("app", [drop, create], false, null)).toEqual({
      applied: [drop, create],
    });
    expect(mysql.calls.map((call) => [call.text, call.params])).toEqual([
      [drop, ["x"]],
      [create, ["x"]],
      [drop, []],
      [create, []],
    ]);
  });

  test("another preflight error is the engine's, with nothing run", async () => {
    const fake = new FakeSqlFactory();
    fake.respond(/^CREATE/, pgSingle());
    fake.respond(/nope/, driverError({ errno: "42601" }, 'syntax error at or near "nope"'));
    const adapter = createPostgresSchemaAdapter(pgConfig, fake.factory, ctx);
    const statements = ["CREATE VIEW public.a AS SELECT 1", "nope"];
    const failure = await adapter.runDefinition("app", statements, true, null).catch((e) => e);
    expect(failure).toBeInstanceOf(SchemaError);
    expect(failure.code).toBe("ddl_failed");
    expect(failure.failure).toMatchObject({
      message: 'syntax error at or near "nope"',
      statement: "nope",
      applied: [],
      notRun: ["CREATE VIEW public.a AS SELECT 1"],
    });
    expect(fake.calls.some((call) => call.text === "BEGIN")).toBe(false);
  });

  test("text whose placeholder the preflight bound is refused", async () => {
    const adapter = createMysqlSchemaAdapter(mysqlConfig, new FakeSqlFactory().factory, ctx);
    await expect(
      adapter.runDefinition("app", ["CREATE VIEW v AS SELECT ?"], false, null),
    ).rejects.toMatchObject({
      code: "invalid_request",
      message:
        "The definition has a parameter placeholder (? or $1), so the server may have run it during the single-statement check. Check the object, then remove the placeholder.",
    });
  });
});

describe("PostgreSQL runDefinition", () => {
  const created = { columns: [], rows: [], command: "CREATE FUNCTION", affected: null };

  test("refuses text the server ran as more than one statement, and rolls back", async () => {
    const fake = new FakeSqlFactory();
    fake.respond(/CREATE/, pgSingle());
    fake.respondExecute(/CREATE/, created);
    fake.respondExecute(/DROP TABLE/, {
      columns: [],
      rows: [[], []],
      command: null,
      affected: null,
    });
    const adapter = createPostgresSchemaAdapter(pgConfig, fake.factory, ctx);
    const text = "CREATE VIEW public.v AS SELECT 1; DROP TABLE t";
    const failure = await adapter.runDefinition("app", [text], false, null).catch((e) => e);
    expect(failure).toBeInstanceOf(SchemaError);
    expect(failure).toMatchObject({
      code: "invalid_request",
      message: "Write exactly one statement.",
    });
    expect(fake.calls.map((call) => call.text)).toEqual([text, "BEGIN", text, "ROLLBACK"]);
  });

  /** Answers each query matching a pattern with the next of its row lists. */
  function sequenced(
    fake: FakeSqlFactory,
    answers: [RegExp, Record<string, unknown>[][]][],
  ): SqlClientFactory {
    return (config, database) => {
      const client = fake.factory(config, database);
      const query: SqlClient["query"] = async (text, params) => {
        const rows = await client.query(text, params);
        const answer = answers.find(([pattern]) => pattern.test(text));
        return answer ? (answer[1].shift() ?? []) : rows;
      };
      return {
        ...client,
        query,
        transaction: (fn) => client.transaction((tx) => fn({ ...tx, query })),
      };
    };
  }

  const guard = { schema: "public", kind: "function" as const, name: "f", args: "x integer" };
  const replace = "CREATE OR REPLACE FUNCTION public.f(x integer) RETURNS int ...";

  function guarded(identities: string[][], xmins: (string | null)[]) {
    const fake = new FakeSqlFactory();
    fake.respond(/^CREATE/, pgSingle());
    fake.respondExecute(/CREATE/, created);
    const identityRows = identities.map((list) => list.map((args) => ({ args })));
    const factory = sequenced(fake, [
      [/identity_arguments\(p\.oid\) AS args/, identityRows],
      [/p\.xmin/, xmins.map((xmin) => (xmin === null ? [] : [{ xmin }]))],
    ]);
    return { fake, adapter: createPostgresSchemaAdapter(pgConfig, factory, ctx) };
  }

  const changesArgs = {
    code: "invalid_request",
    message: "This changes the argument list. Create it as new, then drop the old one.",
  };

  test("commits a replace that rewrote the guarded overload", async () => {
    const { fake, adapter } = guarded([["x integer"], ["x integer"]], ["100", "205"]);
    expect(await adapter.runDefinition("app", [replace], true, guard)).toEqual({
      applied: [replace],
    });
    expect(fake.calls.map((call) => call.text).at(-1)).toBe("COMMIT");
    const xmin = fake.calls.find((call) => /p\.xmin/.test(call.text));
    expect(xmin?.params).toEqual(["public", "f", "f", "x integer"]);
  });

  test("rolls back when a new argument list appears", async () => {
    const lists = [["x integer"], ["x integer", "x text"]];
    const { fake, adapter } = guarded(lists, ["100", "205"]);
    await expect(adapter.runDefinition("app", [replace], true, guard)).rejects.toMatchObject(
      changesArgs,
    );
    expect(fake.calls.map((call) => call.text).at(-1)).toBe("ROLLBACK");
  });

  test("rolls back when the text replaced a different existing overload", async () => {
    const lists = [
      ["x integer", "x text"],
      ["x integer", "x text"],
    ];
    const { fake, adapter } = guarded(lists, ["100", "100"]);
    await expect(adapter.runDefinition("app", [replace], true, guard)).rejects.toMatchObject(
      changesArgs,
    );
    expect(fake.calls.map((call) => call.text).at(-1)).toBe("ROLLBACK");
  });

  test("rolls back when the guarded overload is gone", async () => {
    const { adapter } = guarded([[], []], [null, null]);
    await expect(adapter.runDefinition("app", [replace], true, guard)).rejects.toMatchObject(
      changesArgs,
    );
  });
});

describe("MySQL routines and views", () => {
  const procedureRow = {
    name: "touch",
    returns: null,
    body: "SQL",
    deterministic: "NO",
    dataAccess: "MODIFIES SQL DATA",
    security: "INVOKER",
    comment: "hi",
    definer: "root@%",
  };

  test("reads a procedure's parameters and definition", async () => {
    const fake = new FakeSqlFactory();
    fake.respond(/information_schema\.ROUTINES/, [procedureRow]);
    fake.respond(/information_schema\.PARAMETERS/, [
      { mode: "IN", name: "a", type: "int" },
      { mode: "OUT", name: "b", type: "varchar(20)" },
      { mode: "INOUT", name: "c", type: "decimal(5,2)" },
    ]);
    fake.respondExecute(/SHOW CREATE PROCEDURE/, {
      columns: ["Procedure", "sql_mode", "Create Procedure", "character_set_client"],
      rows: [["touch", "", "CREATE DEFINER=`root`@`%` PROCEDURE `touch`() BEGIN END", "utf8"]],
      command: null,
      affected: null,
    });
    const adapter = createMysqlSchemaAdapter(mysqlConfig, fake.factory, ctx);
    const ref = { schema: null, kind: "procedure" as const, name: "touch", args: null };
    const details = await adapter.routine("app", ref);
    expect(details).toMatchObject({
      ref,
      params: [
        { name: "a", mode: "in", type: "int", default: null },
        { name: "b", mode: "out", type: "varchar(20)", default: null },
        { name: "c", mode: "inout", type: "decimal(5,2)", default: null },
      ],
      returns: null,
      returnsSet: false,
      returnColumns: null,
      language: "SQL",
      security: "invoker",
      deterministic: false,
      volatility: null,
      dataAccess: "MODIFIES SQL DATA",
      comment: "hi",
      owner: "root@%",
      definition: "CREATE DEFINER=`root`@`%` PROCEDURE `touch`() BEGIN END",
      definitionNote: null,
      trigger: false,
      managedTrigger: false,
    });
    const show = fake.calls.find((call) => /SHOW CREATE/.test(call.text));
    expect(show?.text).toBe("SHOW CREATE PROCEDURE `app`.`touch`");
    expect(await adapter.routineIdentities("app", "app", "procedure", "touch")).toEqual([]);
  });

  test("a MySQL definition the user can't read gives definitionNote", async () => {
    const fake = new FakeSqlFactory();
    fake.respond(/information_schema\.ROUTINES/, [procedureRow]);
    fake.respondExecute(/SHOW CREATE PROCEDURE/, {
      columns: ["Procedure", "sql_mode", "Create Procedure"],
      rows: [["touch", "", null]],
      command: null,
      affected: null,
    });
    const adapter = createMysqlSchemaAdapter(mysqlConfig, fake.factory, ctx);
    const details = await adapter.routine("app", {
      schema: null,
      kind: "procedure",
      name: "touch",
      args: null,
    });
    expect(details.definition).toBeNull();
    expect(details.definitionNote).toBe(
      "The server didn't return the definition. Reading it needs you to be the routine's " +
        "definer or to have a privilege such as SHOW_ROUTINE.",
    );
  });

  test("a missing MySQL routine is not_found", async () => {
    const adapter = createMysqlSchemaAdapter(mysqlConfig, new FakeSqlFactory().factory, ctx);
    const ref = { schema: null, kind: "function" as const, name: "nope", args: null };
    await expect(adapter.routine("app", ref)).rejects.toMatchObject({ code: "not_found" });
    await expect(adapter.view("app", { schema: null, table: "nope" })).rejects.toMatchObject({
      code: "not_found",
    });
  });

  const respondView = (fake: FakeSqlFactory, version: string) => {
    fake.respond(/SELECT VERSION/, [{ version }]);
    fake.respond(/information_schema\.VIEWS/, [{ name: "v" }]);
    fake.respond(/information_schema\.COLUMNS/, [
      { name: "id", type: "int", nullable: "YES", comment: "" },
    ]);
    fake.respondExecute(/SHOW CREATE VIEW/, {
      columns: ["View", "Create View"],
      rows: [["v", "CREATE VIEW `v` AS select 1 AS `id`"]],
      command: null,
      affected: null,
    });
    fake.respond(/VIEW_TABLE_USAGE u/, [
      { schema: "app", name: "t", type: "BASE TABLE" },
      { schema: "other", name: "w", type: "VIEW" },
    ]);
    fake.respond(/FROM information_schema\.VIEW_ROUTINE_USAGE/, [{ schema: "app", name: "f" }]);
    fake.respond(/SELECT VIEW_SCHEMA/, [{ schema: "app", name: "top" }]);
  };

  test("reads view dependencies on MySQL 8.0.13+", async () => {
    const fake = new FakeSqlFactory();
    respondView(fake, "8.4.0");
    const adapter = createMysqlSchemaAdapter(mysqlConfig, fake.factory, ctx);
    const view = await adapter.view("app", { schema: null, table: "v" });
    expect(view).toMatchObject({
      ref: { schema: null, table: "v" },
      materialized: false,
      populated: null,
      canRefreshConcurrently: false,
      columns: [{ name: "id", type: "int", nullable: true, comment: "" }],
      definition: "CREATE VIEW `v` AS select 1 AS `id`",
      generated: false,
      dependencies: {
        uses: [
          { kind: "table", schema: null, name: "t", args: null },
          { kind: "view", schema: "other", name: "w", args: null },
          { kind: "function", schema: null, name: "f", args: null },
        ],
        usedBy: [{ kind: "view", schema: null, name: "top", args: null }],
      },
    });
  });

  test("hides the dependencies tab on MariaDB", async () => {
    const fake = new FakeSqlFactory();
    respondView(fake, "11.8.2-MariaDB");
    const adapter = createMysqlSchemaAdapter(
      { ...mysqlConfig, engine: "mariadb" },
      fake.factory,
      ctx,
    );
    const view = await adapter.view("app", { schema: null, table: "v" });
    expect(view.dependencies).toBeNull();
    expect(fake.calls.some((call) => /VIEW_TABLE_USAGE/.test(call.text))).toBe(false);

    const old = new FakeSqlFactory();
    respondView(old, "8.0.12");
    const before = createMysqlSchemaAdapter(mysqlConfig, old.factory, ctx);
    expect((await before.view("app", { schema: null, table: "v" })).dependencies).toBeNull();
  });
});

describe("definitionVersion", () => {
  test("changes with the definition and nothing else that is equal", async () => {
    const base = { kind: "function", name: "f", args: "", definition: "A", signature: "s" };
    const same = await definitionVersion({ ...base });
    expect(same).toBe(await definitionVersion(base));
    expect(same).not.toBe(await definitionVersion({ ...base, definition: "B" }));
    expect(same).not.toBe(await definitionVersion({ ...base, signature: "t" }));
  });
});
