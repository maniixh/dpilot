import { describe, expect, test } from "bun:test";
import type { ConnectionConfig } from "../connections/types.ts";
import type { AdapterContext, SqlClient, SqlClientFactory } from "../engines/types.ts";
import { FakeSqlFactory } from "../testing/fake-sql.ts";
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

  test("marks Dpilot trigger functions managed and other trigger functions as trigger", async () => {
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
      'CREATE VIEW "public"."v" WITH (security_barrier=true) AS\n SELECT id\n   FROM public.t\n  WITH LOCAL CHECK OPTION;',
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

describe("PostgreSQL runDefinition", () => {
  const created = { columns: [], rows: [], command: "CREATE FUNCTION", affected: null };

  test("refuses text the server ran as more than one statement, and rolls back", async () => {
    const fake = new FakeSqlFactory();
    fake.respondExecute(/CREATE/, created);
    fake.respondExecute(/DROP TABLE/, {
      columns: [],
      rows: [[], []],
      command: null,
      affected: null,
    });
    const adapter = createPostgresSchemaAdapter(pgConfig, fake.factory, ctx);
    const failure = await adapter
      .runDefinition("app", ["CREATE VIEW public.v AS SELECT 1; DROP TABLE t"], false, null)
      .catch((error) => error);
    expect(failure).toBeInstanceOf(SchemaError);
    expect(failure).toMatchObject({
      code: "invalid_request",
      message: "Write exactly one statement.",
    });
    expect(fake.calls.map((call) => call.text)).toEqual([
      "BEGIN",
      "CREATE VIEW public.v AS SELECT 1; DROP TABLE t",
      "ROLLBACK",
    ]);
  });

  /** Answers each identity-list query with the next list, inside or outside a transaction. */
  function sequenced(fake: FakeSqlFactory, lists: { args: string }[][]): SqlClientFactory {
    return (config, database) => {
      const client = fake.factory(config, database);
      const query: SqlClient["query"] = async (text, params) => {
        const rows = await client.query(text, params);
        return /identity_arguments/.test(text) ? (lists.shift() ?? []) : rows;
      };
      return {
        ...client,
        query,
        transaction: (fn) => client.transaction((tx) => fn({ ...tx, query })),
      };
    };
  }

  test("rolls back when a new argument list appears", async () => {
    const guard = { schema: "public", kind: "function" as const, name: "f", args: "integer" };
    const same = "CREATE OR REPLACE FUNCTION public.f(integer) RETURNS int ...";
    const kept = new FakeSqlFactory();
    kept.respondExecute(/CREATE/, created);
    const keeps = createPostgresSchemaAdapter(
      pgConfig,
      sequenced(kept, [[{ args: "integer" }], [{ args: "integer" }]]),
      ctx,
    );
    expect(await keeps.runDefinition("app", [same], true, guard)).toEqual({ applied: [same] });
    expect(kept.calls.map((call) => call.text).at(-1)).toBe("COMMIT");

    const fake = new FakeSqlFactory();
    fake.respondExecute(/CREATE/, created);
    const lists = [[{ args: "integer" }], [{ args: "integer" }, { args: "text" }]];
    const adapter = createPostgresSchemaAdapter(pgConfig, sequenced(fake, lists), ctx);
    const changed = "CREATE OR REPLACE FUNCTION public.f(text) RETURNS int ...";
    const failure = await adapter
      .runDefinition("app", [changed], true, guard)
      .catch((error) => error);
    expect(failure).toBeInstanceOf(SchemaError);
    expect(failure).toMatchObject({
      code: "invalid_request",
      message: "This changes the argument list. Create it as new, then drop the old one.",
    });
    const texts = fake.calls.map((call) => call.text);
    expect(texts[0]).toBe("BEGIN");
    expect(texts.at(-1)).toBe("ROLLBACK");
    expect(fake.calls.filter((call) => /identity_arguments/.test(call.text))).toHaveLength(2);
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
      "The server didn't return the definition. Reading it needs you to be the routine's definer or to have a privilege such as SHOW_ROUTINE.",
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
