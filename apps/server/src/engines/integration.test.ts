import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type {
  DdlFailure,
  DraftColumn,
  EngineId,
  OverviewForeignKey,
  QueryRequest,
  QueryRun,
  RoutineKind,
  RoutineRef,
  RoutineValue,
  TableDesign,
  TableDraft,
} from "@dpilot/shared";
import { generatePassword, isPortFree } from "../cli/runtime.ts";
import type { ConnectionConfig } from "../connections/types.ts";
import { createDockerClient } from "../docker/client.ts";
import { resolveDockerEndpoints } from "../docker/endpoint.ts";
import { createDockerEngineApi } from "../docker/engine-api.ts";
import { createInstanceService } from "../instances/service.ts";
import { bunSessionFactory } from "../query/bun-session.ts";
import { createQueryService } from "../query/service.ts";
import type { QueryService } from "../query/types.ts";
import {
  createDefinitionsService,
  type DefinitionsService,
} from "../schema/definitions-service.ts";
import { diff } from "../schema/design-diff.ts";
import { defaultText } from "../schema/overview.ts";
import { createSchemaService } from "../schema/service.ts";
import { managedFunctionName } from "../schema/triggers.ts";
import type { SchemaAdapter } from "../schema/types.ts";
import { openStore } from "../store/database.ts";
import { createHistoryStore } from "../store/history.ts";
import {
  applyDraft,
  column,
  draftOf,
  index,
  newDraft,
  previewDraft,
  refFor,
  routineRefFor,
} from "../testing/schema-fixtures.ts";
import { bunSqlFactory } from "./bun-sql.ts";
import { createAdapter, createDataAdapter, createSchemaAdapter } from "./registry.ts";
import { type DataAdapter, TargetError } from "./types.ts";

const SCRATCH_DB = "dpilot_m4_check";

const SETUP_TIMEOUT_MS = 600_000;

interface Fixture {
  engine: EngineId;
  version: string;
  name: string;
  setup: string[];
}

const MYSQL_SETUP = [
  "CREATE TABLE orders (id INT PRIMARY KEY)",
  "CREATE VIEW order_ids AS SELECT id FROM orders",
  "CREATE PROCEDURE touch_orders() BEGIN SELECT 1; END",
  "CREATE FUNCTION one() RETURNS INT DETERMINISTIC RETURN 1",
  "CREATE USER 'it_reader'@'%' IDENTIFIED BY 'reader-pw'",
  "GRANT SELECT ON app.* TO 'it_reader'@'%'",
];

const FIXTURES: Fixture[] = [
  { engine: "mysql", version: "8.4", name: "it-mysql", setup: MYSQL_SETUP },
  { engine: "mariadb", version: "11.8", name: "it-mariadb", setup: MYSQL_SETUP },
  {
    engine: "postgres",
    version: "17",
    name: "it-postgres",
    setup: [
      "CREATE TABLE orders (id INT PRIMARY KEY)",
      "CREATE VIEW order_ids AS SELECT id FROM orders",
      "CREATE PROCEDURE touch_orders() LANGUAGE sql AS 'SELECT 1'",
      "CREATE FUNCTION one() RETURNS int LANGUAGE sql AS 'SELECT 1'",
      "CREATE USER it_reader PASSWORD 'reader-pw'",
    ],
  },
];

/** The grid tables live in their own database so the explorer checks keep an exact object list. */
const DATA_DB = "data_it";

const MYSQL_DATA_SETUP = [
  `CREATE TABLE grid (id BIGINT PRIMARY KEY, at DATETIME(6), note TEXT, img BLOB)`,
  `INSERT INTO grid VALUES
    (9007199254740992, '2024-01-02 03:04:05.123456', 'big', X'0102'),
    (9007199254740993, '2024-01-02 03:04:05.654321', 'bigger', NULL),
    (1, NULL, 'one', NULL),
    (2, NULL, NULL, NULL)`,
  "CREATE TABLE capped (id INT PRIMARY KEY, label VARCHAR(5))",
];

const POSTGRES_DATA_SETUP = [
  `CREATE TABLE grid (id BIGINT PRIMARY KEY, at TIMESTAMP(6), tags INT[], note TEXT, img BYTEA)`,
  `INSERT INTO grid VALUES
    (9007199254740992, '2024-01-02 03:04:05.123456', '{1,2}', 'big', '\\x0102'),
    (9007199254740993, '2024-01-02 03:04:05.654321', '{}', 'bigger', NULL),
    (1, NULL, NULL, 'one', NULL),
    (2, NULL, NULL, NULL, NULL)`,
  "CREATE TABLE capped (id INT PRIMARY KEY, label VARCHAR(5))",
  "CREATE TABLE covering (id INT, note TEXT, PRIMARY KEY (id) INCLUDE (note))",
  "INSERT INTO covering VALUES (1, NULL)",
];

function dataSetup(engine: EngineId): string[] {
  return engine === "postgres" ? POSTGRES_DATA_SETUP : MYSQL_DATA_SETUP;
}

const docker = createDockerClient({
  resolveEndpoints: () =>
    resolveDockerEndpoints({
      env: process.env,
      platform: process.platform,
      homeDir: process.env.HOME ?? process.env.USERPROFILE ?? "",
    }),
  timeoutMs: 10_000,
});
const instances = createInstanceService({
  docker: createDockerEngineApi(docker),
  isPortFree,
  generatePassword,
});

const configs = new Map<string, ConnectionConfig>();

async function configFor(fixture: Fixture): Promise<ConnectionConfig> {
  const detail = await instances.get(fixture.name);
  if (detail.connection === null) throw new Error(`${fixture.name} has no connection`);
  return {
    engine: fixture.engine,
    host: detail.connection.host,
    port: detail.connection.port,
    username: detail.connection.user,
    password: detail.connection.password,
    database: null,
    tls: { mode: "off", ca: null },
    readOnly: false,
  };
}

function adapterFor(config: ConnectionConfig) {
  return createAdapter(config, bunSqlFactory, { managed: true, readOnly: false });
}

async function failure(run: () => Promise<unknown>): Promise<TargetError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof TargetError) return error;
    throw error;
  }
  throw new Error("expected a TargetError");
}

async function waitReady(name: string): Promise<void> {
  await instances.settled(name);
  const deadline = Date.now() + SETUP_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const { state } = await instances.get(name);
    if (state.status === "ready") return;
    if (["failed", "unhealthy", "stopped", "dead"].includes(state.status)) {
      throw new Error(`${name} did not start: ${JSON.stringify(state)}`);
    }
    await Bun.sleep(1000);
  }
  throw new Error(`${name} was not ready in time`);
}

async function closedPort(): Promise<number> {
  const listener = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: { data() {} },
  });
  const { port } = listener;
  listener.stop(true);
  return port;
}

describe.skipIf(process.env.DPILOT_INTEGRATION !== "1")("explorer adapters", () => {
  beforeAll(async () => {
    await Promise.all(
      FIXTURES.map(async (fixture) => {
        await instances.create({
          engine: fixture.engine,
          version: fixture.version,
          name: fixture.name,
          database: "app",
        });
        await waitReady(fixture.name);
        const config = await configFor(fixture);
        configs.set(fixture.name, config);
        const client = bunSqlFactory(config, "app");
        try {
          for (const statement of fixture.setup) await client.query(statement);
          await client.query(`CREATE DATABASE ${DATA_DB}`);
        } finally {
          await client.close();
        }
        const dataClient = bunSqlFactory(config, DATA_DB);
        try {
          for (const statement of dataSetup(fixture.engine)) await dataClient.query(statement);
        } finally {
          await dataClient.close();
        }
      }),
    );
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    await Promise.allSettled(
      FIXTURES.map((fixture) => instances.remove(fixture.name, { removeVolume: true })),
    );
  }, SETUP_TIMEOUT_MS);

  for (const fixture of FIXTURES) {
    const config = () => {
      const found = configs.get(fixture.name);
      if (!found) throw new Error(`${fixture.name} was not set up`);
      return found;
    };
    const schema = fixture.engine === "postgres" ? "public" : null;

    test(`${fixture.engine} separates app from the system databases`, async () => {
      const adapter = adapterFor(config());
      try {
        const databases = await adapter.databases();
        expect(databases.find((d) => d.name === "app")).toMatchObject({ system: false });
        const system = databases.filter((d) => d.system).map((d) => d.name);
        expect(system).toContain(fixture.engine === "postgres" ? "postgres" : "mysql");
      } finally {
        await adapter.close();
      }
    });

    test(`${fixture.engine} lists the table, view, procedure and function`, async () => {
      const adapter = adapterFor(config());
      const pg = fixture.engine === "postgres";
      try {
        expect(await adapter.objects("app", schema)).toEqual({
          tables: ["orders"],
          views: [{ name: "order_ids", materialized: false }],
          procedures: [{ name: "touch_orders", args: pg ? "" : null, trigger: false }],
          functions: [{ name: "one", args: pg ? "" : null, trigger: false }],
        });
      } finally {
        await adapter.close();
      }
    });

    test(`${fixture.engine} reports info`, async () => {
      const adapter = adapterFor(config());
      try {
        const info = await adapter.info();
        expect(info.engine).toBe(fixture.engine);
        expect(info.version.length).toBeGreaterThan(0);
        expect(info.uptimeSeconds).toBeGreaterThan(0);
      } finally {
        await adapter.close();
      }
    });

    test(`${fixture.engine} reports variables`, async () => {
      const adapter = adapterFor(config());
      try {
        expect((await adapter.variables()).length).toBeGreaterThan(100);
      } finally {
        await adapter.close();
      }
    });

    test(`${fixture.engine} lets a fresh user with no default database list them`, async () => {
      const adapter = adapterFor({ ...config(), username: "it_reader", password: "reader-pw" });
      try {
        const names = (await adapter.databases()).map((d) => d.name);
        expect(names).toContain("app");
      } finally {
        await adapter.close();
      }
    });

    test(`${fixture.engine} classifies a wrong password as auth_failed`, async () => {
      const adapter = adapterFor({ ...config(), password: "wrong-password" });
      try {
        expect((await failure(() => adapter.info())).code).toBe("auth_failed");
      } finally {
        await adapter.close();
      }
    });

    describe(`${fixture.engine} data`, () => {
      const ref = { schema, table: "grid" };
      const noFilter = { filters: [], search: null };
      const BIG = "9007199254740992";
      const BIGGER = "9007199254740993";

      const withData = async <T>(use: (adapter: DataAdapter) => Promise<T>): Promise<T> => {
        const adapter = createDataAdapter(config(), bunSqlFactory, {
          managed: true,
          readOnly: false,
        });
        try {
          return await use(adapter);
        } finally {
          await adapter.close();
        }
      };

      /** Every row as column â†’ cell, ordered by id. */
      const readGrid = (adapter: DataAdapter) =>
        adapter.rows(DATA_DB, { ref, ...noFilter, sort: [], offset: 0, limit: 100 });
      const column = async (adapter: DataAdapter, name: string) => {
        const meta = await adapter.table(DATA_DB, ref);
        return meta.columns.findIndex((c) => c.name === name);
      };
      const noteOf = async (adapter: DataAdapter, id: string) => {
        const page = await readGrid(adapter);
        const index = await column(adapter, "note");
        const at = (page.keys ?? []).findIndex((key) => key.id === id);
        return page.rows[at]?.[index];
      };

      const withQuery = async <T>(use: (query: QueryService) => Promise<T>): Promise<T> => {
        const query = createQueryService({
          resolve: async () => ({ config: config(), ctx: { managed: true, readOnly: false } }),
          sessions: bunSessionFactory,
          history: createHistoryStore(openStore(":memory:")),
          now: Date.now,
        });
        try {
          return await use(query);
        } finally {
          await query.closeAll();
        }
      };
      const TAB = crypto.randomUUID();
      const runRequest = (sql: string): QueryRequest => ({
        runId: crypto.randomUUID(),
        sql,
        database: null,
        tab: TAB,
        maxRows: 1000,
        confirmed: false,
      });

      test("cancel stops a long statement within 2 s and the tab still runs", async () => {
        await withQuery(async (query) => {
          const sleep = runRequest(
            fixture.engine === "postgres" ? "SELECT pg_sleep(5)" : "SELECT SLEEP(5)",
          );
          const started = Date.now();
          const pending = query.run("s.it", sleep);
          await Bun.sleep(500);
          await query.cancel("s.it", sleep.runId);
          const cancelled = await pending;
          expect(Date.now() - started).toBeLessThan(2000);
          expect(cancelled.stopped).not.toBeNull();
          const next = await query.run("s.it", runRequest("SELECT 1"));
          expect(next).toMatchObject({ stopped: null, summary: { succeeded: 1 } });
        });
      });

      test.skipIf(fixture.engine === "postgres")(
        "CALL returns every result set and the session stays usable",
        async () => {
          await withQuery(async (query) => {
            const client = bunSqlFactory(config(), DATA_DB);
            try {
              await client.query("DROP PROCEDURE IF EXISTS two_sets");
              await client.query(
                "CREATE PROCEDURE two_sets(OUT o INT) BEGIN " +
                  "SELECT 1 AS a; SELECT 2 AS b, 3 AS c; SET o = 42; END",
              );
            } finally {
              await client.close();
            }
            await query.run("s.it", runRequest(`USE ${DATA_DB}`));
            const result = await query.run("s.it", runRequest("CALL two_sets(@o); SELECT @o"));
            expect(result.stopped).toBeNull();
            const rowsOf = (index: number, resultSet: number) => {
              const outcome = result.outcomes.find(
                (o) => o.index === index && o.resultSet === resultSet,
              );
              if (outcome?.kind !== "rows") throw new Error("expected rows");
              return outcome;
            };
            expect(rowsOf(0, 0).columns.map((c) => c.name)).toEqual(["a"]);
            expect(rowsOf(0, 1).columns.map((c) => c.name)).toEqual(["b", "c"]);
            expect(rowsOf(0, 1).rows[0]?.map(String)).toEqual(["2", "3"]);
            expect(rowsOf(1, 0).rows[0]?.map(String)).toEqual(["42"]);
            const next = await query.run("s.it", runRequest("SELECT 7"));
            expect(next).toMatchObject({ stopped: null, summary: { succeeded: 1 } });
          });
        },
      );

      test("USE and SET persist across runs on one tab", async () => {
        await withQuery(async (query) => {
          const [setup, probe] =
            fixture.engine === "postgres"
              ? ["SET application_name = 'dpilot_it'", "SHOW application_name"]
              : [`USE ${DATA_DB}; SET @v = 7`, "SELECT DATABASE(), @v"];
          await query.run("s.it", runRequest(setup));
          const result = await query.run("s.it", runRequest(probe));
          const outcome = result.outcomes[0];
          if (outcome?.kind !== "rows") throw new Error("expected rows");
          expect(outcome.rows[0]?.map(String)).toEqual(
            fixture.engine === "postgres" ? ["dpilot_it"] : [DATA_DB, "7"],
          );
        });
      });

      test("pages, sorts and filters rows", async () => {
        await withData(async (adapter) => {
          const sorted = await adapter.rows(DATA_DB, {
            ref,
            ...noFilter,
            sort: [{ column: "id", direction: "asc" }],
            offset: 1,
            limit: 2,
          });
          expect(sorted.keys).toEqual([{ id: "2" }, { id: BIG }]);
          const filtered = await adapter.rows(DATA_DB, {
            ref,
            filters: [{ op: "like", column: "note", value: "big%" }],
            search: null,
            sort: [{ column: "id", direction: "desc" }],
            offset: 0,
            limit: 10,
          });
          expect(filtered.keys).toEqual([{ id: BIGGER }, { id: BIG }]);
        });
      });

      test("updates only the row with a key above 2^53", async () => {
        await withData(async (adapter) => {
          await adapter.update(DATA_DB, {
            ref,
            key: { id: BIGGER },
            values: { note: { set: "changed" } },
          });
          expect(await noteOf(adapter, BIGGER)).toBe("changed");
          expect(await noteOf(adapter, BIG)).toBe("big");
        });
      });

      test("round-trips microseconds and arrays through update", async () => {
        await withData(async (adapter) => {
          const names = fixture.engine === "postgres" ? ["at", "tags"] : ["at"];
          const read = async () => {
            const page = await readGrid(adapter);
            const spot = (page.keys ?? []).findIndex((key) => key.id === BIG);
            return Promise.all(
              names.map(async (name) => page.rows[spot]?.[await column(adapter, name)]),
            );
          };
          const before = await read();
          expect(before[0]).toBe("2024-01-02 03:04:05.123456");
          if (fixture.engine === "postgres") expect(before[1]).toBe("{1,2}");
          await adapter.update(DATA_DB, {
            ref,
            key: { id: BIG },
            values: Object.fromEntries(
              names.map((name, index) => [name, { set: before[index] as string }]),
            ),
          });
          expect(await read()).toEqual(before);
        });
      });

      test("uploads and downloads a blob", async () => {
        await withData(async (adapter) => {
          const bytes = new Uint8Array([0, 1, 2, 255]);
          await adapter.writeCell(DATA_DB, ref, { id: "1" }, "img", bytes);
          const back = await adapter.readCell(DATA_DB, ref, { id: "1" }, "img");
          expect(Array.from(back)).toEqual(Array.from(bytes));
        });
      });

      test("counts and sums", async () => {
        await withData(async (adapter) => {
          const small = { ref, filters: [{ op: "lt" as const, column: "id", value: "10" }] };
          expect(await adapter.count(DATA_DB, { ...small, search: null })).toBe(2);
          const { values } = await adapter.aggregate(DATA_DB, {
            ...small,
            search: null,
            aggregates: [{ fn: "sum", column: "id" }],
          });
          expect(Number(values[0])).toBe(3);
        });
      });

      test("deletes by key", async () => {
        await withData(async (adapter) => {
          await adapter.remove(DATA_DB, { ref, keys: [{ id: "2" }] });
          expect(await adapter.count(DATA_DB, { ref, ...noFilter })).toBe(3);
        });
      });

      test("refuses an over-length varchar instead of truncating", async () => {
        await withData(async (adapter) => {
          const capped = { schema, table: "capped" };
          await expect(
            adapter.insert(DATA_DB, {
              ref: capped,
              values: { id: { set: "1" }, label: { set: "far too long" } },
            }),
          ).rejects.toBeInstanceOf(TargetError);
          expect(await adapter.count(DATA_DB, { ref: capped, ...noFilter })).toBe(0);
        });
      });

      if (fixture.engine === "postgres") {
        test("edits a table whose primary key INCLUDEs a nullable column", async () => {
          await withData(async (adapter) => {
            const covering = { schema, table: "covering" };
            const meta = await adapter.table(DATA_DB, covering);
            expect(meta).toMatchObject({ primaryKey: ["id"], editable: true });
            await adapter.update(DATA_DB, {
              ref: covering,
              key: { id: "1" },
              values: { note: { set: "filled" } },
            });
            const page = await adapter.rows(DATA_DB, {
              ref: covering,
              ...noFilter,
              sort: [],
              offset: 0,
              limit: 10,
            });
            expect(page.rows).toEqual([[1, "filled"]]);
          });
        });
      }
    });

    describe(`${fixture.engine} schema`, () => {
      const pg = fixture.engine === "postgres";
      const ref = (table: string) => refFor(fixture.engine, table);
      const collation = pg ? null : "utf8mb4_general_ci";
      const text = (name: string, extra: Partial<DraftColumn> = {}) =>
        column(name, pg ? "character varying(100)" : "varchar(100)", { collation, ...extra });
      const int = (name: string, extra: Partial<DraftColumn> = {}) =>
        column(name, pg ? "integer" : "int", extra);
      const idColumn = () =>
        int("id", {
          nullable: false,
          autoIncrement: pg ? "identity_by_default" : "auto_increment",
        });
      const schemaAdapter = () => {
        const adapter = createSchemaAdapter({ ...config(), database: SCRATCH_DB }, bunSqlFactory, {
          managed: true,
          readOnly: false,
        });
        return adapter;
      };
      const admin = () => bunSqlFactory(config(), "app");

      beforeAll(async () => {
        const client = admin();
        try {
          await client.query(`DROP DATABASE IF EXISTS ${SCRATCH_DB}`);
          await client.query(`CREATE DATABASE ${SCRATCH_DB}`);
        } finally {
          await client.close();
        }
      });

      afterAll(async () => {
        const client = admin();
        try {
          await client.query(`DROP DATABASE IF EXISTS ${SCRATCH_DB}`);
        } finally {
          await client.close();
        }
      });

      async function create(adapter: SchemaAdapter, draft: TableDraft): Promise<TableDesign> {
        await applyDraft(adapter, fixture.engine, SCRATCH_DB, null, draft);
        return adapter.design(SCRATCH_DB, draft.ref);
      }

      test("an unchanged design yields no statements", async () => {
        const adapter = schemaAdapter();
        try {
          const draft = newDraft(
            ref("m4_all"),
            [
              idColumn(),
              text("title", { nullable: false, comment: "it's a \\ title" }),
              int("qty", { nullable: false, default: { kind: "literal", text: "7" } }),
              text("note"),
            ],
            {
              comment: "all attributes",
              primaryKey: { name: null, columns: ["id"] },
              indexes: [
                index("idx_title", [{ column: "title", direction: "asc", length: null }], {
                  unique: true,
                }),
              ],
              checks: [{ name: "chk_qty", expression: "qty >= 0", originalName: null }],
            },
          );
          const design = await create(adapter, draft);
          expect(design.columns.every((c) => c.editable)).toBe(true);
          const preview = await previewDraft(
            adapter,
            fixture.engine,
            SCRATCH_DB,
            design,
            draftOf(design),
          );
          expect(preview.statements).toEqual([]);
          expect(design.comment).toBe("all attributes");
          expect(design.primaryKey?.columns).toEqual(["id"]);
          expect(design.columns.find((c) => c.name === "title")?.comment).toBe("it's a \\ title");
          const again = await adapter.design(SCRATCH_DB, draft.ref);
          expect(again.version).toBe(design.version);
        } finally {
          await adapter.close();
        }
      });

      test("round-trips a comment with quotes and backslashes", async () => {
        const adapter = schemaAdapter();
        try {
          const comment = `a 'quoted' \\ back\\slash "double"`;
          const draft = newDraft(ref("m4_comment"), [idColumn(), text("name", { comment })], {
            comment,
            primaryKey: { name: null, columns: ["id"] },
          });
          const design = await create(adapter, draft);
          expect(design.comment).toBe(comment);
          expect(design.columns.find((c) => c.name === "name")?.comment).toBe(comment);
        } finally {
          await adapter.close();
        }
      });

      if (!pg) {
        test("keeps untouched MySQL column attributes", async () => {
          const adapter = schemaAdapter();
          try {
            const draft = newDraft(
              ref("m4_attrs"),
              [
                idColumn(),
                text("label", { comment: "kept", invisible: true }),
                column("touched_at", "timestamp", {
                  nullable: false,
                  default: { kind: "expression", sql: "CURRENT_TIMESTAMP" },
                  onUpdate: "CURRENT_TIMESTAMP",
                }),
              ],
              { primaryKey: { name: null, columns: ["id"] } },
            );
            const design = await create(adapter, draft);
            const label = design.columns.find((c) => c.name === "label");
            expect(label).toMatchObject({ comment: "kept", invisible: true, collation });
            const edited = draftOf(design);
            edited.columns = edited.columns.map((c) =>
              c.name === "id" ? { ...c, comment: "renamed id" } : c,
            );
            const altered = await applyDraft(adapter, fixture.engine, SCRATCH_DB, design, edited);
            expect(altered.length).toBeGreaterThan(0);
            const after = await adapter.design(SCRATCH_DB, draft.ref);
            expect(after.columns.find((c) => c.name === "label")).toMatchObject({
              comment: "kept",
              invisible: true,
              collation,
            });
            expect(after.columns.find((c) => c.name === "touched_at")?.onUpdate).toBe(
              design.columns.find((c) => c.name === "touched_at")?.onUpdate,
            );
          } finally {
            await adapter.close();
          }
        });
      }

      test("creates, alters and drops a table with an FK and full-text index", async () => {
        const adapter = schemaAdapter();
        try {
          const parent = await create(
            adapter,
            newDraft(ref("m4_parent"), [idColumn()], {
              primaryKey: { name: null, columns: ["id"] },
            }),
          );
          const body = text("body");
          const draft = newDraft(
            ref("m4_child"),
            [idColumn(), int("parent_id", { nullable: false }), body],
            {
              primaryKey: { name: null, columns: ["id"] },
              indexes: [
                index("idx_parent", [{ column: "parent_id", direction: "asc", length: null }]),
                index("ft_body", [{ column: "body", direction: "asc", length: null }], {
                  method: "fulltext",
                  fulltextConfig: pg ? "english" : null,
                }),
              ],
              foreignKeys: [
                {
                  name: "fk_child_parent",
                  columns: ["parent_id"],
                  refSchema: pg ? "public" : null,
                  refTable: parent.ref.table,
                  refColumns: ["id"],
                  onDelete: "cascade",
                  onUpdate: "restrict",
                  originalName: null,
                },
              ],
            },
          );
          const design = await create(adapter, draft);
          expect(design.foreignKeys).toHaveLength(1);
          expect(design.foreignKeys[0]).toMatchObject({
            name: "fk_child_parent",
            onDelete: "cascade",
          });
          expect(design.indexes.map((i) => i.name)).toContain("ft_body");
          const incoming = await adapter.design(SCRATCH_DB, parent.ref);
          expect(incoming.incomingForeignKeys.map((f) => f.name)).toEqual(["fk_child_parent"]);

          const edited = draftOf(design);
          edited.columns.push(int("extra"));
          edited.foreignKeys = [];
          const applied = await applyDraft(adapter, fixture.engine, SCRATCH_DB, design, edited);
          expect(applied.length).toBeGreaterThan(0);
          const altered = await adapter.design(SCRATCH_DB, draft.ref);
          expect(altered.columns.map((c) => c.name)).toContain("extra");
          expect(altered.foreignKeys).toEqual([]);

          const q = (name: string) => (pg ? `"public"."${name}"` : `\`${name}\``);
          await adapter.run(
            SCRATCH_DB,
            [`DROP TABLE ${q("m4_child")}`, `DROP TABLE ${q("m4_parent")}`],
            pg,
          );
          await expect(adapter.design(SCRATCH_DB, draft.ref)).rejects.toMatchObject({
            code: "not_found",
          });
        } finally {
          await adapter.close();
        }
      });

      /** Applies the edit, re-reads, and checks the re-read design diffs to nothing. */
      async function applyAndReread(
        adapter: SchemaAdapter,
        design: TableDesign,
        edited: TableDraft,
      ): Promise<TableDesign> {
        const applied = await applyDraft(adapter, fixture.engine, SCRATCH_DB, design, edited);
        expect(applied.length).toBeGreaterThan(0);
        const reread = await adapter.design(SCRATCH_DB, edited.ref);
        const again = await previewDraft(
          adapter,
          fixture.engine,
          SCRATCH_DB,
          reread,
          draftOf(reread),
        );
        expect(again.statements).toEqual([]);
        return reread;
      }

      const parentOf = (adapter: SchemaAdapter, name: string) =>
        create(
          adapter,
          newDraft(ref(name), [idColumn()], { primaryKey: { name: null, columns: ["id"] } }),
        );

      const fkTo = (parent: TableDesign, column: string, name: string) => ({
        name,
        columns: [column],
        refSchema: pg ? "public" : null,
        refTable: parent.ref.table,
        refColumns: ["id"],
        onDelete: "no_action" as const,
        onUpdate: "no_action" as const,
        originalName: null,
      });

      if (pg) {
        test("changes a text default column to integer with USING", async () => {
          const adapter = schemaAdapter();
          try {
            const draft = newDraft(
              ref("m4_using"),
              [
                idColumn(),
                column("status", "text", { default: { kind: "literal", text: "active" } }),
              ],
              { primaryKey: { name: null, columns: ["id"] } },
            );
            const design = await create(adapter, draft);
            await adapter.run(
              SCRATCH_DB,
              [`INSERT INTO "public"."m4_using" ("status") VALUES ('7')`],
              true,
            );
            const edited = draftOf(design);
            edited.columns = edited.columns.map((c) =>
              c.name === "status"
                ? {
                    ...c,
                    type: "integer",
                    using: "status::integer",
                    default: { kind: "literal", text: "0" },
                  }
                : c,
            );
            const reread = await applyAndReread(adapter, design, edited);
            const status = reread.columns.find((c) => c.name === "status");
            expect(status?.type).toBe("integer");
            expect(status?.default).toEqual({ kind: "literal", text: "0" });
          } finally {
            await adapter.close();
          }
        });

        test("changes the primary key to include a new column", async () => {
          const adapter = schemaAdapter();
          try {
            const design = await create(
              adapter,
              newDraft(ref("m4_pk"), [idColumn()], {
                primaryKey: { name: null, columns: ["id"] },
              }),
            );
            const edited = draftOf(design);
            edited.columns.push(
              int("tenant", { nullable: false, default: { kind: "literal", text: "0" } }),
            );
            edited.primaryKey = {
              name: edited.primaryKey?.name ?? null,
              columns: ["id", "tenant"],
            };
            const reread = await applyAndReread(adapter, design, edited);
            expect(reread.primaryKey?.columns).toEqual(["id", "tenant"]);
          } finally {
            await adapter.close();
          }
        });
      }

      if (!pg) {
        test("redefines an index that backs a foreign key", async () => {
          const adapter = schemaAdapter();
          try {
            const parent = await parentOf(adapter, "m4_idxfk_parent");
            const design = await create(
              adapter,
              newDraft(ref("m4_idxfk"), [idColumn(), int("a"), int("b")], {
                primaryKey: { name: null, columns: ["id"] },
                indexes: [index("idx_a", [{ column: "a", direction: "asc", length: null }])],
                foreignKeys: [fkTo(parent, "a", "fk_a")],
              }),
            );
            const edited = draftOf(design);
            edited.indexes = edited.indexes.map((i) =>
              i.name === "idx_a"
                ? { ...i, parts: [...i.parts, { column: "b", direction: "asc", length: null }] }
                : i,
            );
            const reread = await applyAndReread(adapter, design, edited);
            expect(reread.foreignKeys.map((f) => f.name)).toEqual(["fk_a"]);
            expect(reread.indexes.find((i) => i.name === "idx_a")?.parts).toHaveLength(2);
          } finally {
            await adapter.close();
          }
        });
      }

      test("replaces a check constraint with a changed one", async () => {
        const adapter = schemaAdapter();
        try {
          const design = await create(
            adapter,
            newDraft(ref("m4_check"), [idColumn(), int("qty")], {
              primaryKey: { name: null, columns: ["id"] },
              checks: [{ name: "chk_m4_check", expression: "qty >= 0", originalName: null }],
            }),
          );
          const edited = draftOf(design);
          edited.checks = [{ name: "chk_m4_check2", expression: "qty >= 1", originalName: null }];
          const reread = await applyAndReread(adapter, design, edited);
          expect(reread.checks.map((c) => c.name)).toEqual(["chk_m4_check2"]);
        } finally {
          await adapter.close();
        }
      });

      test("applies a chained column rename", async () => {
        const adapter = schemaAdapter();
        try {
          const design = await create(
            adapter,
            newDraft(ref("m4_chain"), [idColumn(), int("a"), text("b")], {
              primaryKey: { name: null, columns: ["id"] },
            }),
          );
          const edited = draftOf(design);
          edited.columns = edited.columns.map((c) =>
            c.name === "b" ? { ...c, name: "c" } : c.name === "a" ? { ...c, name: "b" } : c,
          );
          const reread = await applyAndReread(adapter, design, edited);
          expect(reread.columns.map((c) => c.name)).toEqual(["id", "b", "c"]);
          expect(reread.columns.find((c) => c.name === "b")?.type).toBe(
            design.columns.find((c) => c.name === "a")?.type,
          );
        } finally {
          await adapter.close();
        }
      });

      test("replaces an indexed foreign-key column with a same-named new one", async () => {
        const adapter = schemaAdapter();
        try {
          const parent = await parentOf(adapter, "m4_swap_parent");
          const design = await create(
            adapter,
            newDraft(ref("m4_swap"), [idColumn(), int("user_id")], {
              primaryKey: { name: null, columns: ["id"] },
              indexes: [index("idx_user", [{ column: "user_id", direction: "asc", length: null }])],
              foreignKeys: [fkTo(parent, "user_id", "fk_user")],
            }),
          );
          const edited = draftOf(design);
          edited.columns = edited.columns.map((c) =>
            c.name === "user_id" ? { ...c, originalName: null } : c,
          );
          const reread = await applyAndReread(adapter, design, edited);
          expect(reread.indexes.map((i) => i.name)).toContain("idx_user");
          expect(reread.foreignKeys.map((f) => f.name)).toEqual(["fk_user"]);
        } finally {
          await adapter.close();
        }
      });

      const raw = async (...statements: string[]) => {
        const client = bunSqlFactory(config(), SCRATCH_DB);
        try {
          for (const statement of statements) await client.execute(statement);
        } finally {
          await client.close();
        }
      };

      const rawQuery = async (statement: string) => {
        const client = bunSqlFactory(config(), SCRATCH_DB);
        try {
          return await client.query(statement);
        } finally {
          await client.close();
        }
      };

      const commentOn = (draft: TableDraft, ...names: string[]): TableDraft => ({
        ...draft,
        columns: draft.columns.map((c) =>
          names.includes(c.name) ? { ...c, comment: `edited ${c.name}` } : c,
        ),
      });

      const rejection = (run: () => unknown): string => {
        try {
          run();
        } catch (error) {
          expect(error).toMatchObject({ code: "invalid_request" });
          return String((error as Error).message);
        }
        throw new Error("expected an invalid_request");
      };

      const serviceFor = (adapter: SchemaAdapter, readOnly = false) =>
        createSchemaService({
          schema: (_target, use) => use(adapter, { managed: true, readOnly }, fixture.engine),
          invalidate: () => {},
          forgetDatabase: (_target, db) => adapter.closeDatabase(db),
          resolve: async () => ({
            config: { ...config(), database: SCRATCH_DB },
            ctx: { managed: true, readOnly },
          }),
        });

      test("the service previews exactly what it applies", async () => {
        const adapter = schemaAdapter();
        const service = serviceFor(adapter);
        try {
          const created = newDraft(ref("m4_svc_same"), [idColumn(), text("title")], {
            primaryKey: { name: null, columns: ["id"] },
          });
          await service.apply("t", SCRATCH_DB, { draft: created, version: null, confirmed: false });
          const design = await service.design("t", SCRATCH_DB, created.ref);
          const edited = {
            ...draftOf(design),
            comment: "edited",
            columns: [...draftOf(design).columns, text("extra", { comment: "it's" })],
          };
          const request = { draft: edited, version: design.version };
          const preview = await service.preview("t", SCRATCH_DB, request);
          const result = await service.apply("t", SCRATCH_DB, { ...request, confirmed: false });
          expect(preview.statements.length).toBeGreaterThan(0);
          expect(result.applied).toEqual(preview.statements);
          const reread = await service.design("t", SCRATCH_DB, created.ref);
          expect(reread.columns.map((c) => c.name)).toEqual(["id", "title", "extra"]);
          const again = await service.preview("t", SCRATCH_DB, {
            draft: draftOf(reread),
            version: reread.version,
          });
          expect(again.statements).toEqual([]);
        } finally {
          await adapter.close();
        }
      });

      test("rejects a stale design after a concurrent ALTER and runs nothing", async () => {
        const adapter = schemaAdapter();
        const service = serviceFor(adapter);
        try {
          const created = newDraft(ref("m4_svc_stale"), [int("id"), text("note")]);
          await service.apply("t", SCRATCH_DB, { draft: created, version: null, confirmed: false });
          const design = await service.design("t", SCRATCH_DB, created.ref);
          await raw("ALTER TABLE m4_svc_stale ADD COLUMN sneaky INT");
          const edited = { ...draftOf(design), comment: "mine" };
          await expect(
            service.apply("t", SCRATCH_DB, {
              draft: edited,
              version: design.version,
              confirmed: true,
            }),
          ).rejects.toMatchObject({ code: "stale_design" });
          const reread = await service.design("t", SCRATCH_DB, created.ref);
          expect(reread.comment).toBe("");
          expect(reread.columns.map((c) => c.name)).toContain("sneaky");
        } finally {
          await adapter.close();
        }
      });

      test("asks for confirmation before dropping a column, then drops it", async () => {
        const adapter = schemaAdapter();
        const service = serviceFor(adapter);
        try {
          const created = newDraft(ref("m4_svc_drop"), [int("id"), text("note")]);
          await service.apply("t", SCRATCH_DB, { draft: created, version: null, confirmed: false });
          const design = await service.design("t", SCRATCH_DB, created.ref);
          const draft = draftOf(design);
          const dropped = { ...draft, columns: draft.columns.filter((c) => c.name !== "note") };
          const request = { draft: dropped, version: design.version };
          const refusal = await service
            .apply("t", SCRATCH_DB, { ...request, confirmed: false })
            .catch((error: unknown) => error);
          expect(refusal).toMatchObject({ code: "confirmation_required" });
          const statements = (refusal as { statements: string[] }).statements;
          expect(statements.join(" ")).toContain("DROP COLUMN");
          expect((await service.design("t", SCRATCH_DB, created.ref)).columns).toHaveLength(2);
          const result = await service.apply("t", SCRATCH_DB, { ...request, confirmed: true });
          expect(result.applied).toEqual(statements);
          const reread = await service.design("t", SCRATCH_DB, created.ref);
          expect(reread.columns.map((c) => c.name)).toEqual(["id"]);
        } finally {
          await adapter.close();
        }
      });

      test("refuses changes on a read-only connection and leaves the table alone", async () => {
        const adapter = schemaAdapter();
        const writer = serviceFor(adapter);
        const reader = serviceFor(adapter, true);
        try {
          const created = newDraft(ref("m4_svc_ro"), [int("id")]);
          await writer.apply("t", SCRATCH_DB, { draft: created, version: null, confirmed: false });
          const design = await writer.design("t", SCRATCH_DB, created.ref);
          const request = { draft: { ...draftOf(design), comment: "no" }, version: design.version };
          await expect(
            reader.apply("t", SCRATCH_DB, { ...request, confirmed: true }),
          ).rejects.toMatchObject({ code: "read_only" });
          await expect(
            reader.tableApply("t", SCRATCH_DB, {
              ref: created.ref,
              op: { kind: "drop" },
              confirmed: true,
            }),
          ).rejects.toMatchObject({ code: "read_only" });
          expect((await reader.design("t", SCRATCH_DB, created.ref)).version).toBe(design.version);
        } finally {
          await adapter.close();
        }
      });

      test("ddl_failed reports what ran and what did not", async () => {
        const adapter = schemaAdapter();
        const service = serviceFor(adapter);
        try {
          const parent = newDraft(ref("m4_svc_parent"), [int("id", { nullable: false })], {
            primaryKey: { name: null, columns: ["id"] },
          });
          await service.apply("t", SCRATCH_DB, { draft: parent, version: null, confirmed: false });
          const child = newDraft(
            ref("m4_svc_child"),
            [int("id", { nullable: false }), int("pid"), text("tag")],
            {
              primaryKey: { name: null, columns: ["id"] },
              foreignKeys: [
                {
                  name: "fk_p",
                  columns: ["pid"],
                  refSchema: pg ? "public" : null,
                  refTable: "m4_svc_parent",
                  refColumns: ["id"],
                  onDelete: "no_action",
                  onUpdate: "no_action",
                  originalName: null,
                },
              ],
            },
          );
          await service.apply("t", SCRATCH_DB, { draft: child, version: null, confirmed: false });
          await raw(
            "INSERT INTO m4_svc_child (id, tag) VALUES (1, 'dup')",
            "INSERT INTO m4_svc_child (id, tag) VALUES (2, 'dup')",
          );
          const design = await service.design("t", SCRATCH_DB, child.ref);
          const draft = draftOf(design);
          const edited = {
            ...draft,
            foreignKeys: draft.foreignKeys.map((f) => ({ ...f, onDelete: "cascade" as const })),
            indexes: [
              index("uq_tag", [{ column: "tag", direction: "asc", length: null }], {
                unique: true,
              }),
            ],
          };
          const failure = await service
            .apply("t", SCRATCH_DB, { draft: edited, version: design.version, confirmed: true })
            .catch((error: unknown) => error);
          expect(failure).toMatchObject({ code: "ddl_failed" });
          const body = (failure as { failure: DdlFailure }).failure;
          expect(body.error).toBe("ddl_failed");
          expect(body.statement.length).toBeGreaterThan(0);
          if (pg) {
            expect(body.applied).toEqual([]);
          } else {
            expect(body.applied).toHaveLength(1);
            expect(body.applied[0]).toContain("DROP FOREIGN KEY");
            expect(body.notRun).toHaveLength(1);
            expect(body.notRun[0]).toContain("ADD");
          }
        } finally {
          await adapter.close();
        }
      });

      test("creates and drops a throwaway database, closing our own client first", async () => {
        const adapter = schemaAdapter();
        const service = serviceFor(adapter);
        const name = "dpilot_m4_tmp";
        const create = {
          kind: "create",
          name,
          charset: pg ? null : "utf8mb4",
          collation: pg ? null : "utf8mb4_general_ci",
          encoding: pg ? "UTF8" : null,
          locale: pg ? "C" : null,
        } as const;
        const exists = async () => {
          const rows = await rawQuery(
            pg
              ? `SELECT datname FROM pg_database WHERE datname = '${name}'`
              : `SELECT schema_name FROM information_schema.schemata WHERE schema_name = '${name}'`,
          );
          return rows.length > 0;
        };
        try {
          await raw(`DROP DATABASE IF EXISTS ${name}`);
          const preview = await service.databasePreview("t", { op: create });
          const result = await service.databaseApply("t", { op: create });
          expect(result.applied).toEqual(preview.statements);
          expect(await exists()).toBe(true);
          // Opens (and caches) a client bound to the new database.
          await adapter.literalMode(name);
          const drop = { kind: "drop", name, confirmName: name, force: false } as const;
          await expect(service.databaseApply("t", { op: drop })).rejects.toMatchObject({
            code: "confirmation_required",
          });
          await service.databaseApply("t", { op: drop, confirmed: true });
          expect(await exists()).toBe(false);
          const own = { ...drop, name: SCRATCH_DB, confirmName: SCRATCH_DB };
          await expect(
            service.databaseApply("t", { op: own, confirmed: true }),
          ).rejects.toMatchObject({ code: "invalid_request" });
        } finally {
          await raw(`DROP DATABASE IF EXISTS ${name}`);
          await adapter.close();
        }
      });

      test("creates, replaces and drops a trigger that fires", async () => {
        const adapter = schemaAdapter();
        const service = serviceFor(adapter);
        const triggerOp = (
          op: "create" | "replace" | "drop",
          body: string,
          design: TableDesign | null,
          name = "m4_trg",
        ) => {
          const old = design?.triggers.find((item) => item.name === "m4_trg");
          return {
            ref: ref("m4_trg_t"),
            op,
            trigger: {
              name,
              timing: "before" as const,
              events: ["insert" as const],
              level: "row" as const,
              when: null,
              body,
            },
            originalName: old?.name ?? null,
            version: old?.version ?? null,
            confirmed: true,
          };
        };
        const noteAfterInsert = async () => {
          await raw("DELETE FROM m4_trg_t");
          await raw("INSERT INTO m4_trg_t (id) VALUES (1)");
          const [row] = await rawQuery("SELECT note FROM m4_trg_t WHERE id = 1");
          return row?.note;
        };
        const body = (note: string) =>
          pg ? `BEGIN NEW.note := '${note}'; RETURN NEW; END` : `SET NEW.note = '${note}'`;
        try {
          await raw("CREATE TABLE m4_trg_t (id INT PRIMARY KEY, note VARCHAR(20))");
          const read = () => service.design("t", SCRATCH_DB, ref("m4_trg_t"));
          await service.triggerApply("t", SCRATCH_DB, triggerOp("create", body("one"), null));
          const created = await read();
          expect(created.triggers).toHaveLength(1);
          expect(created.triggers[0]).toMatchObject({
            name: "m4_trg",
            timing: "before",
            events: ["insert"],
            level: "row",
            editable: true,
          });
          expect(created.triggers[0]?.body).toContain("one");
          if (pg) expect(created.triggers[0]).toMatchObject({ managed: true });
          expect(await noteAfterInsert()).toBe("one");

          const replace = triggerOp("replace", body("two"), created);
          await service.triggerApply("t", SCRATCH_DB, { ...replace, confirmed: true });
          const replaced = await read();
          expect(replaced.triggers[0]?.body).toContain("two");
          expect(await noteAfterInsert()).toBe("two");
          // The old version is stale once replaced.
          await expect(
            service.triggerApply("t", SCRATCH_DB, { ...replace, confirmed: true }),
          ).rejects.toMatchObject({ code: "stale_design" });

          const drop = triggerOp("drop", "", replaced);
          await expect(
            service.triggerApply("t", SCRATCH_DB, { ...drop, confirmed: false }),
          ).rejects.toMatchObject({ code: "confirmation_required" });
          await service.triggerApply("t", SCRATCH_DB, drop);
          expect((await read()).triggers).toEqual([]);
          expect(await noteAfterInsert()).toBeNull();
          if (pg) {
            const left = await rawQuery(
              "SELECT 1 FROM pg_proc WHERE proname LIKE 'dpilot_trg_%' AND prosrc LIKE '%two%'",
            );
            expect(left).toEqual([]);
          }
        } finally {
          await raw("DROP TABLE IF EXISTS m4_trg_t");
          await adapter.close();
        }
      });

      test("a trigger op on a missing table is not_found and refuses read-only", async () => {
        const adapter = schemaAdapter();
        try {
          const request = {
            ref: ref("m4_no_such_table"),
            op: "create" as const,
            trigger: {
              name: "x",
              timing: "after" as const,
              events: ["insert" as const],
              level: "row" as const,
              when: null,
              body: pg ? "BEGIN RETURN NEW; END" : "SET @a = 1",
            },
            originalName: null,
            version: null,
          };
          await expect(
            serviceFor(adapter).triggerApply("t", SCRATCH_DB, request),
          ).rejects.toMatchObject({ code: "not_found" });
          await expect(
            serviceFor(adapter, true).triggerApply("t", SCRATCH_DB, request),
          ).rejects.toMatchObject({ code: "read_only" });
        } finally {
          await adapter.close();
        }
      });

      const triggerInput = (name: string, body: string) => ({
        name,
        timing: "before" as const,
        events: ["insert" as const],
        level: "row" as const,
        when: null,
        body,
      });

      if (!pg) {
        test("replacing a trigger keeps its place in the firing order", async () => {
          const adapter = schemaAdapter();
          const service = serviceFor(adapter);
          const tableRef = ref("m4_ord_t");
          const append = (letter: string) =>
            `SET NEW.note = CONCAT(IFNULL(NEW.note, ''), '${letter}')`;
          const op = (
            kind: "create" | "replace",
            name: string,
            letter: string,
            old: { name: string; version: string } | null = null,
          ) => ({
            ref: tableRef,
            op: kind,
            trigger: triggerInput(name, append(letter)),
            originalName: old?.name ?? null,
            version: old?.version ?? null,
            confirmed: true,
          });
          try {
            await raw("CREATE TABLE m4_ord_t (id INT PRIMARY KEY, note VARCHAR(20))");
            for (const [name, letter] of [
              ["m4_a", "a"],
              ["m4_b", "b"],
              ["m4_c", "c"],
            ] as const) {
              await service.triggerApply("t", SCRATCH_DB, op("create", name, letter));
            }
            const before = await service.design("t", SCRATCH_DB, tableRef);
            expect(before.triggers.map((item) => item.name)).toEqual(["m4_a", "m4_b", "m4_c"]);
            const middle = before.triggers[1];
            if (!middle) throw new Error("missing trigger");
            await service.triggerApply("t", SCRATCH_DB, op("replace", "m4_b", "B", middle));
            const after = await service.design("t", SCRATCH_DB, tableRef);
            expect(after.triggers.map((item) => item.name)).toEqual(["m4_a", "m4_b", "m4_c"]);
            await raw("INSERT INTO m4_ord_t (id) VALUES (1)");
            const [row] = await rawQuery("SELECT note FROM m4_ord_t WHERE id = 1");
            expect(row?.note).toBe("aBc");
          } finally {
            await raw("DROP TABLE IF EXISTS m4_ord_t");
            await adapter.close();
          }
        });
      }

      if (pg) {
        test("partition clones of a trigger are neither listed nor counted as users", async () => {
          const adapter = schemaAdapter();
          const service = serviceFor(adapter);
          const body = "BEGIN RETURN NEW; END";
          try {
            await raw(
              "CREATE TABLE m4_part (id INT, note VARCHAR(20)) PARTITION BY RANGE (id)",
              "CREATE TABLE m4_part_1 PARTITION OF m4_part FOR VALUES FROM (0) TO (100)",
              `CREATE FUNCTION m4_part_fn() RETURNS trigger LANGUAGE plpgsql AS $$ ${body} $$`,
              "COMMENT ON FUNCTION m4_part_fn() IS 'dpilot:trigger'",
              "CREATE TRIGGER m4_pt BEFORE INSERT ON m4_part FOR EACH ROW EXECUTE FUNCTION m4_part_fn()",
            );
            const child = ref("m4_part_1");
            expect((await service.design("t", SCRATCH_DB, child)).triggers).toEqual([]);
            expect(await adapter.functionUsers(SCRATCH_DB, child, "m4_part_fn")).toBe(1);
            const create = {
              ref: child,
              op: "create" as const,
              trigger: triggerInput("m4_own", body),
              originalName: null,
              version: null,
              confirmed: true,
            };
            const names = () =>
              rawQuery("SELECT proname FROM pg_proc WHERE proname LIKE 'dpilot_trg_%'");
            await service.triggerApply("t", SCRATCH_DB, create);
            const [own] = (await service.design("t", SCRATCH_DB, child)).triggers;
            expect(own).toMatchObject({ name: "m4_own", managed: true });
            await service.triggerApply("t", SCRATCH_DB, {
              ...create,
              op: "drop",
              originalName: "m4_own",
              version: own?.version ?? null,
            });
            expect(await names()).toEqual([]);
            await service.triggerApply("t", SCRATCH_DB, create);
            expect(await names()).toHaveLength(1);
          } finally {
            await raw(
              "DROP TABLE IF EXISTS m4_part",
              "DROP FUNCTION IF EXISTS m4_part_fn()",
              "DROP FUNCTION IF EXISTS dpilot_trg_x()",
            );
            await adapter.close();
          }
        });

        test("a leftover function with the computed name is never overwritten", async () => {
          const adapter = schemaAdapter();
          const service = serviceFor(adapter);
          try {
            await raw("CREATE TABLE m4_left (id INT PRIMARY KEY)");
            const name = managedFunctionName("public", "m4_left", "m4_lt");
            await raw(
              `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN OLD; END $$`,
            );
            await service.triggerApply("t", SCRATCH_DB, {
              ref: ref("m4_left"),
              op: "create",
              trigger: triggerInput("m4_lt", "BEGIN RETURN NEW; END"),
              originalName: null,
              version: null,
              confirmed: true,
            });
            const [row] = await rawQuery(`SELECT prosrc FROM pg_proc WHERE proname = '${name}'`);
            expect(String(row?.prosrc)).toContain("RETURN OLD");
            const [made] = (await service.design("t", SCRATCH_DB, ref("m4_left"))).triggers;
            expect(made?.functionName).toBe(`${name}_1`);
          } finally {
            await raw("DROP TABLE IF EXISTS m4_left");
            await raw(
              `DROP FUNCTION IF EXISTS ${managedFunctionName("public", "m4_left", "m4_lt")}()`,
            );
            await raw("DROP FUNCTION IF EXISTS dpilot_trg_x()");
            await adapter.close();
          }
        });

        test("an unmanaged trigger is read-only but can be dropped, keeping its function", async () => {
          const adapter = schemaAdapter();
          const service = serviceFor(adapter);
          try {
            await raw(
              "CREATE TABLE m4_trg_u (id INT PRIMARY KEY)",
              "CREATE FUNCTION m4_trg_u_fn() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$",
              "CREATE TRIGGER m4_u AFTER INSERT ON m4_trg_u FOR EACH ROW EXECUTE FUNCTION m4_trg_u_fn()",
            );
            const design = await service.design("t", SCRATCH_DB, ref("m4_trg_u"));
            const [found] = design.triggers;
            expect(found).toMatchObject({ name: "m4_u", managed: false, editable: false });
            expect(found?.body).toContain("RETURN NEW");
            const request = {
              ref: ref("m4_trg_u"),
              op: "replace" as const,
              trigger: {
                name: "m4_u",
                timing: "after" as const,
                events: ["insert" as const],
                level: "row" as const,
                when: null,
                body: "BEGIN RETURN NEW; END",
              },
              originalName: "m4_u",
              version: found?.version ?? null,
              confirmed: true,
            };
            await expect(service.triggerApply("t", SCRATCH_DB, request)).rejects.toMatchObject({
              code: "unsupported",
            });
            await service.triggerApply("t", SCRATCH_DB, { ...request, op: "drop" });
            expect((await service.design("t", SCRATCH_DB, ref("m4_trg_u"))).triggers).toEqual([]);
            const kept = await rawQuery("SELECT 1 FROM pg_proc WHERE proname = 'm4_trg_u_fn'");
            expect(kept).toHaveLength(1);
          } finally {
            await raw("DROP TABLE IF EXISTS m4_trg_u", "DROP FUNCTION IF EXISTS m4_trg_u_fn()");
            await adapter.close();
          }
        });

        test("creates, renames and drops a schema", async () => {
          const adapter = schemaAdapter();
          const service = serviceFor(adapter);
          const schemas = async () =>
            (await rawQuery("SELECT schema_name FROM information_schema.schemata")).map((row) =>
              String(row.schema_name),
            );
          try {
            await service.schemaApply("t", SCRATCH_DB, { op: { kind: "create", name: "m4_sch" } });
            expect(await schemas()).toContain("m4_sch");
            await service.schemaApply("t", SCRATCH_DB, {
              op: { kind: "rename", name: "m4_sch", to: "m4_sch2" },
            });
            const drop = { kind: "drop", name: "m4_sch2", confirmName: "m4_sch2" } as const;
            await expect(service.schemaApply("t", SCRATCH_DB, { op: drop })).rejects.toMatchObject({
              code: "confirmation_required",
            });
            await service.schemaApply("t", SCRATCH_DB, { op: drop, confirmed: true });
            expect(await schemas()).not.toContain("m4_sch2");
          } finally {
            await raw(
              "DROP SCHEMA IF EXISTS m4_sch CASCADE",
              "DROP SCHEMA IF EXISTS m4_sch2 CASCADE",
            );
            await adapter.close();
          }
        });
      }
      if (!pg) {
        test("keeps binary defaults when another attribute is edited", async () => {
          const adapter = schemaAdapter();
          try {
            await raw(
              "CREATE TABLE m4_bin (id INT PRIMARY KEY, b BINARY(3) DEFAULT 'ab', " +
                "vb VARBINARY(10) DEFAULT 'xy')",
            );
            const design = await adapter.design(SCRATCH_DB, ref("m4_bin"));
            const before = (name: string) => design.columns.find((c) => c.name === name);
            expect(before("b")).toMatchObject({ editable: true });
            // MariaDB reports binary defaults as a hex expression, which also round-trips.
            if (fixture.engine === "mysql") {
              expect(before("b")?.default).toEqual({ kind: "literal", text: "ab" });
              expect(before("vb")?.default).toEqual({ kind: "literal", text: "xy" });
            }
            const reread = await applyAndReread(
              adapter,
              design,
              commentOn(draftOf(design), "b", "vb"),
            );
            for (const name of ["b", "vb"]) {
              const column = reread.columns.find((c) => c.name === name);
              expect(column?.comment).toBe(`edited ${name}`);
              expect(column?.default).toEqual(before(name)?.default ?? { kind: "none" });
            }
          } finally {
            await adapter.close();
          }
        });

        test("keeps expression defaults, generated columns and checks with quotes", async () => {
          const adapter = schemaAdapter();
          try {
            await raw(
              "CREATE TABLE m4_esc (id INT PRIMARY KEY, " +
                "d VARCHAR(30) DEFAULT (concat('a', 'b')), " +
                "e VARCHAR(30) DEFAULT 'z', " +
                "g VARCHAR(60) GENERATED ALWAYS AS (concat(`e`, 'x''y')) STORED, " +
                "CONSTRAINT chk_esc CHECK (`e` <> 'q''r'))",
            );
            const design = await adapter.design(SCRATCH_DB, ref("m4_esc"));
            const touched = ["d", "e", "g"];
            const edited = commentOn(draftOf(design), ...touched);
            edited.checks = edited.checks.map((c) => ({ ...c, name: "chk_esc2" }));
            const reread = await applyAndReread(adapter, design, edited);
            const get = (table: TableDesign, name: string) =>
              table.columns.find((c) => c.name === name);
            for (const name of touched) {
              expect(get(reread, name)?.comment).toBe(`edited ${name}`);
            }
            expect(get(reread, "d")?.default).toEqual(
              get(design, "d")?.default ?? { kind: "none" },
            );
            expect(get(reread, "g")?.generated).toEqual(get(design, "g")?.generated ?? null);
            expect(JSON.stringify(get(reread, "g")?.generated)).toContain("x");
            expect(reread.checks.map((c) => c.name)).toEqual(["chk_esc2"]);
            expect(reread.checks[0]?.expression).toBe(design.checks[0]?.expression ?? "");
            expect(reread.checks[0]?.expression).toContain("'");
          } finally {
            await adapter.close();
          }
        });

        test("reads the live auto-increment counter without changing the version", async () => {
          const adapter = schemaAdapter();
          try {
            await raw(
              "CREATE TABLE m4_counter (id INT AUTO_INCREMENT PRIMARY KEY, v INT)",
              "INSERT INTO m4_counter (v) VALUES (1)",
            );
            const design = await adapter.design(SCRATCH_DB, ref("m4_counter"));
            expect(design.options.autoIncrement).toBe("2");
            await raw("INSERT INTO m4_counter (v) VALUES (2), (3)");
            const later = await adapter.design(SCRATCH_DB, ref("m4_counter"));
            expect(later.options.autoIncrement).toBe("4");
            expect(later.version).toBe(design.version);
            const preview = await previewDraft(
              adapter,
              fixture.engine,
              SCRATCH_DB,
              design,
              draftOf(design),
            );
            expect(preview.statements).toEqual([]);
          } finally {
            await adapter.close();
          }
        });
      }

      if (fixture.engine === "mariadb") {
        test("locks a column with a column-level CHECK and keeps the check", async () => {
          const adapter = schemaAdapter();
          try {
            await raw("CREATE TABLE m4_colcheck (id INT PRIMARY KEY, a INT CHECK (a > 0), b INT)");
            const design = await adapter.design(SCRATCH_DB, ref("m4_colcheck"));
            expect(design.columns.find((c) => c.name === "a")).toMatchObject({
              editable: false,
              reason: "Has a column-level CHECK; edit it in the SQL editor",
            });
            expect(design.checks).toEqual([]);
            const userTypes = new Set<string>();
            rejection(() =>
              diff(design, commentOn(draftOf(design), "a"), { dialect: "mysql", userTypes }),
            );
            await applyAndReread(adapter, design, commentOn(draftOf(design), "b"));
            const [counted] = await rawQuery(
              "SELECT COUNT(*) AS total FROM information_schema.CHECK_CONSTRAINTS " +
                "WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'm4_colcheck'",
            );
            expect(Number(counted?.total)).toBe(1);
          } finally {
            await adapter.close();
          }
        });
      }

      if (pg) {
        test("reads constraints and indexes the builder can't rebuild as read-only", async () => {
          const adapter = schemaAdapter();
          try {
            await raw(
              "CREATE TABLE m4_pp (id INT PRIMARY KEY)",
              "CREATE TABLE m4_odd (id INT PRIMARY KEY, pid INT, q INT, name VARCHAR(100), " +
                "CONSTRAINT fk_def FOREIGN KEY (pid) REFERENCES m4_pp (id) DEFERRABLE INITIALLY DEFERRED, " +
                "CONSTRAINT chk_ni CHECK (q > 0) NO INHERIT)",
              "ALTER TABLE m4_odd ADD CONSTRAINT chk_nv CHECK (q < 100) NOT VALID",
              'CREATE INDEX ic ON m4_odd (name COLLATE "C")',
              "CREATE INDEX io ON m4_odd (q) WITH (fillfactor = 50)",
              "CREATE INDEX ie ON m4_odd (lower(name) DESC)",
              "CREATE INDEX iok ON m4_odd (q)",
            );
            const design = await adapter.design(SCRATCH_DB, ref("m4_odd"));
            const flags = (items: { name: string; editable: boolean }[]) =>
              Object.fromEntries(items.map((i) => [i.name, i.editable]));
            expect(flags(design.foreignKeys)).toEqual({ fk_def: false });
            expect(flags(design.checks)).toEqual({ chk_ni: false, chk_nv: false });
            expect(flags(design.indexes)).toEqual({ ic: false, io: false, ie: false, iok: true });
            const edited = commentOn(draftOf(design), "name");
            await applyAndReread(adapter, design, edited);
            const [row] = await rawQuery(
              "SELECT (SELECT condeferrable FROM pg_constraint WHERE conname = 'fk_def') AS deferrable, " +
                "(SELECT connoinherit FROM pg_constraint WHERE conname = 'chk_ni') AS noinherit, " +
                "(SELECT convalidated FROM pg_constraint WHERE conname = 'chk_nv') AS validated",
            );
            expect(row).toMatchObject({ deferrable: true, noinherit: true, validated: false });
            const userTypes = new Set<string>();
            const changeFk = draftOf(design);
            changeFk.foreignKeys = changeFk.foreignKeys.map((f) => ({ ...f, onDelete: "cascade" }));
            rejection(() => diff(design, changeFk, { dialect: "postgres", userTypes }));
            const dropAll = draftOf(design);
            dropAll.foreignKeys = [];
            dropAll.checks = [];
            expect(diff(design, dropAll, { dialect: "postgres", userTypes })).toHaveLength(3);
          } finally {
            await adapter.close();
          }
        });
      }

      test("the overview matches M4's per-table designs on the fixture schema", async () => {
        const adapter = schemaAdapter();
        const schemaName = pg ? "public" : null;
        const setup = pg
          ? [
              "CREATE SCHEMA m5_other",
              "CREATE TABLE m5_other.accounts (id integer PRIMARY KEY)",
              "CREATE TABLE public.m5_parent (id integer, region text, " +
                "label varchar(20) DEFAULT 'it''s', PRIMARY KEY (id, region), UNIQUE (label))",
              "COMMENT ON TABLE public.m5_parent IS 'parents'",
              "COMMENT ON COLUMN public.m5_parent.label IS 'the label'",
              "CREATE TABLE public.m5_child (id integer GENERATED BY DEFAULT AS IDENTITY " +
                "PRIMARY KEY, parent_id integer, region text, " +
                "manager_id integer REFERENCES public.m5_child (id), " +
                "account_id integer REFERENCES m5_other.accounts (id) ON DELETE SET NULL, " +
                "FOREIGN KEY (parent_id, region) REFERENCES public.m5_parent (id, region) " +
                "ON DELETE CASCADE)",
              "CREATE INDEX m5_child_by_region ON public.m5_child (region, parent_id)",
              "CREATE VIEW public.m5_overview_v AS SELECT id FROM public.m5_child",
              "CREATE PROCEDURE public.m5_sum_proc(IN min_total numeric(10,2), " +
                "OUT how_many integer) LANGUAGE plpgsql AS $$ BEGIN how_many := 1; END $$",
              "CREATE FUNCTION public.m5_sum_fn(x integer) RETURNS integer " +
                "LANGUAGE sql AS 'SELECT x'",
            ]
          : [
              "CREATE TABLE m5_parent (id INT, region VARCHAR(10), " +
                "label VARCHAR(20) DEFAULT 'it''s' COMMENT 'the label', " +
                "PRIMARY KEY (id, region), UNIQUE KEY m5_parent_label (label)) COMMENT 'parents'",
              "CREATE TABLE m5_child (id INT AUTO_INCREMENT PRIMARY KEY, parent_id INT, " +
                "region VARCHAR(10), manager_id INT, " +
                "CONSTRAINT m5_child_manager FOREIGN KEY (manager_id) REFERENCES m5_child (id), " +
                "CONSTRAINT m5_child_parent FOREIGN KEY (parent_id, region) " +
                "REFERENCES m5_parent (id, region) ON DELETE CASCADE, " +
                "KEY m5_child_by_region (region, parent_id))",
              "CREATE VIEW m5_overview_v AS SELECT id FROM m5_child",
              "CREATE PROCEDURE m5_sum_proc(IN min_total DECIMAL(10,2), OUT how_many INT) " +
                "BEGIN SET how_many = 1; END",
              "CREATE FUNCTION m5_sum_fn(x INT) RETURNS INT DETERMINISTIC RETURN x",
            ];
        const keysOf = (fks: readonly Omit<OverviewForeignKey, "schema" | "table">[]) =>
          fks
            .map(({ name, columns, refSchema, refTable, refColumns, onDelete, onUpdate }) => ({
              name,
              columns,
              refSchema,
              refTable,
              refColumns,
              onDelete,
              onUpdate,
            }))
            .sort((a, b) => a.name.localeCompare(b.name));
        try {
          await raw(...setup);
          const overview = await adapter.overview(SCRATCH_DB, schemaName);
          expect(overview.schema).toBe(schemaName);
          const child = overview.tables.find((table) => table.name === "m5_child");
          expect(child?.indexes.map((index) => index.name)).toContain("m5_child_by_region");
          const childKeys = overview.foreignKeys.filter((key) => key.table === "m5_child");
          expect(childKeys.map((key) => key.refTable).sort()).toEqual(
            pg ? ["accounts", "m5_child", "m5_parent"] : ["m5_child", "m5_parent"],
          );
          const composite = childKeys.find((key) => key.refTable === "m5_parent");
          expect(composite?.columns).toEqual(["parent_id", "region"]);
          expect(composite?.refColumns).toEqual(["id", "region"]);
          const view = overview.tables.find((table) => table.name === "m5_overview_v");
          expect(view?.kind).toBe("view");
          expect(view?.columns.map((col) => col.name)).toEqual(["id"]);

          let compared = 0;
          for (const table of overview.tables.filter((entry) => entry.kind === "table")) {
            let design: TableDesign;
            try {
              design = await adapter.design(SCRATCH_DB, { schema: schemaName, table: table.name });
            } catch (error) {
              // Partitioned tables aren't designed by M4.
              if ((error as { code?: string }).code === "unsupported") continue;
              throw error;
            }
            compared++;
            const pk = design.primaryKey?.columns ?? [];
            expect({
              comment: table.comment,
              columns: table.columns,
              primary: table.indexes.filter((index) => index.primary).map((index) => index.columns),
              indexes: table.indexes
                .filter((index) => !index.primary)
                .map(({ name, columns, unique }) => ({ name, columns, unique })),
              foreignKeys: keysOf(overview.foreignKeys.filter((key) => key.table === table.name)),
            }).toEqual({
              comment: design.comment,
              columns: design.columns.map((col) => ({
                name: col.name,
                type: col.type,
                nullable: col.nullable,
                default: defaultText(col.default),
                comment: col.comment,
                pk: pk.includes(col.name) ? pk.indexOf(col.name) + 1 : null,
              })),
              primary: design.primaryKey === null ? [] : [pk],
              indexes: design.indexes.map((index) => ({
                name: index.name,
                columns: index.parts.map((part) =>
                  "column" in part ? part.column : part.expression,
                ),
                unique: index.unique,
              })),
              foreignKeys: keysOf(design.foreignKeys),
            });
          }
          expect(compared).toBeGreaterThanOrEqual(2);

          const summary = await adapter.routinesSummary(SCRATCH_DB, schemaName, false);
          const signatureOf = (name: string) =>
            summary.routines.find((routine) => routine.ref.name === name)?.signature;
          const intType = fixture.engine === "mariadb" ? "int(11)" : pg ? "integer" : "int";
          expect(signatureOf("m5_sum_proc")).toBe(
            pg
              ? "IN min_total numeric, OUT how_many integer"
              : `IN min_total decimal(10,2), OUT how_many ${intType}`,
          );
          expect(signatureOf("m5_sum_fn")).toBe(`x ${intType}`);
        } finally {
          await raw(
            "DROP VIEW IF EXISTS m5_overview_v",
            "DROP PROCEDURE IF EXISTS m5_sum_proc",
            "DROP FUNCTION IF EXISTS m5_sum_fn",
            "DROP TABLE IF EXISTS m5_child",
            "DROP TABLE IF EXISTS m5_parent",
            ...(pg ? ["DROP SCHEMA IF EXISTS m5_other CASCADE"] : []),
          );
          await adapter.close();
        }
      });

      if (pg) {
        test("the overview shows a partitioned table once, with one foreign key", async () => {
          const adapter = schemaAdapter();
          const explorer = adapterFor(config());
          try {
            await raw(
              "CREATE TABLE public.m5_orders (id integer PRIMARY KEY) PARTITION BY RANGE (id)",
              "CREATE TABLE public.m5_orders_1 PARTITION OF public.m5_orders " +
                "FOR VALUES FROM (0) TO (100)",
              "CREATE TABLE public.m5_orders_2 PARTITION OF public.m5_orders " +
                "FOR VALUES FROM (100) TO (200)",
              "CREATE TABLE public.m5_lines (id integer PRIMARY KEY, " +
                "order_id integer REFERENCES public.m5_orders (id))",
            );
            const overview = await adapter.overview(SCRATCH_DB, "public");
            const names = overview.tables
              .map((table) => table.name)
              .filter((name) => name.startsWith("m5_orders") || name === "m5_lines");
            expect(names).toEqual(["m5_lines", "m5_orders"]);
            const keys = overview.foreignKeys.filter(
              (key) => key.table === "m5_lines" || key.table.startsWith("m5_orders"),
            );
            expect(keys.map((key) => [key.table, key.refTable])).toEqual([
              ["m5_lines", "m5_orders"],
            ]);
            const objects = await explorer.objects(SCRATCH_DB, "public");
            expect(objects.tables.filter((name) => name.startsWith("m5_orders"))).toEqual([
              "m5_orders",
            ]);
          } finally {
            await raw(
              "DROP TABLE IF EXISTS public.m5_lines",
              "DROP TABLE IF EXISTS public.m5_orders",
            );
            await adapter.close();
            await explorer.close();
          }
        });
      }

      describe("routines and views", () => {
        const mariadb = fixture.engine === "mariadb";
        const intType = pg ? "integer" : mariadb ? "int(11)" : "int";
        const routine = (kind: RoutineKind, name: string, args?: string | null) =>
          routineRefFor(fixture.engine, kind, name, args);

        test("reads a procedure with IN, OUT and INOUT parameters", async () => {
          const adapter = schemaAdapter();
          try {
            await raw(
              pg
                ? "CREATE PROCEDURE public.m5_proc(IN a integer, OUT b text, INOUT c numeric) " +
                    "LANGUAGE plpgsql AS $$ BEGIN b := a::text; END $$"
                : "CREATE PROCEDURE m5_proc(IN a INT, OUT b VARCHAR(20), INOUT c DECIMAL(5,2)) " +
                    "COMMENT 'reads' BEGIN SET b = CONCAT(a); END",
            );
            const args = pg ? "IN a integer, OUT b text, INOUT c numeric" : null;
            const ref = routine("procedure", "m5_proc", args);
            const details = await adapter.routine(SCRATCH_DB, ref);
            expect(details.ref).toEqual(ref);
            expect(details.params).toEqual([
              { name: "a", mode: "in", type: intType, default: null },
              { name: "b", mode: "out", type: pg ? "text" : "varchar(20)", default: null },
              { name: "c", mode: "inout", type: pg ? "numeric" : "decimal(5,2)", default: null },
            ]);
            expect(details).toMatchObject({
              returns: null,
              returnsSet: false,
              returnColumns: null,
              security: pg ? "invoker" : "definer",
              comment: pg ? "" : "reads",
              definitionNote: null,
              trigger: false,
              managedTrigger: false,
            });
            expect(details.definition).toContain("m5_proc");
            if (pg) {
              expect(
                await adapter.routineIdentities(SCRATCH_DB, "public", "procedure", "m5_proc"),
              ).toEqual(["IN a integer, OUT b text, INOUT c numeric"]);
            }
          } finally {
            await adapter.close();
          }
        });

        test("the version changes when the body changes", async () => {
          const adapter = schemaAdapter();
          try {
            const create = (value: number) =>
              pg
                ? "CREATE OR REPLACE FUNCTION public.m5_ver() RETURNS integer " +
                  `LANGUAGE sql AS 'SELECT ${value}'`
                : `CREATE FUNCTION m5_ver() RETURNS INT DETERMINISTIC RETURN ${value}`;
            await raw(create(1));
            const ref = routine("function", "m5_ver");
            const first = await adapter.routine(SCRATCH_DB, ref);
            expect((await adapter.routine(SCRATCH_DB, ref)).version).toBe(first.version);
            await raw(...(pg ? [] : ["DROP FUNCTION m5_ver"]), create(2));
            const second = await adapter.routine(SCRATCH_DB, ref);
            expect(second.definition).not.toBe(first.definition);
            expect(second.version).not.toBe(first.version);
            expect(second.returns).toBe(intType);
          } finally {
            await adapter.close();
          }
        });

        test("reads view dependencies on PostgreSQL and MySQL 8.0.13+", async () => {
          const adapter = schemaAdapter();
          try {
            await raw(
              "CREATE TABLE m5_base (id INT PRIMARY KEY)",
              pg
                ? "CREATE FUNCTION public.m5_double(x integer) RETURNS integer " +
                    "LANGUAGE sql AS 'SELECT x * 2'"
                : "CREATE FUNCTION m5_double(x INT) RETURNS INT DETERMINISTIC RETURN x * 2",
              "CREATE VIEW m5_v AS SELECT id, m5_double(id) AS d FROM m5_base",
              "CREATE VIEW m5_top AS SELECT id FROM m5_v",
            );
            const view = await adapter.view(SCRATCH_DB, ref("m5_v"));
            expect(view.columns.map((c) => c.name)).toEqual(["id", "d"]);
            expect(view.definition).toContain("m5_base");
            expect(view.generated).toBe(pg);
            expect(view.materialized).toBe(false);
            if (mariadb) {
              expect(view.dependencies).toBeNull();
              return;
            }
            const schemaName = pg ? "public" : null;
            expect(view.dependencies).toEqual({
              uses: [
                { kind: "table", schema: schemaName, name: "m5_base", args: null },
                {
                  kind: "function",
                  schema: schemaName,
                  name: "m5_double",
                  args: pg ? "x integer" : null,
                },
              ],
              usedBy: [{ kind: "view", schema: schemaName, name: "m5_top", args: null }],
            });
          } finally {
            await adapter.close();
          }
        });

        if (pg) {
          test("reads two PostgreSQL overloads as separate routines", async () => {
            const adapter = schemaAdapter();
            try {
              await raw(
                "CREATE FUNCTION public.m5_price(q integer) RETURNS integer " +
                  "LANGUAGE sql AS 'SELECT q'",
                "CREATE FUNCTION public.m5_price(q integer, note text) RETURNS integer " +
                  "LANGUAGE sql AS 'SELECT q + 1'",
              );
              expect(
                await adapter.routineIdentities(SCRATCH_DB, "public", "function", "m5_price"),
              ).toEqual(["q integer", "q integer, note text"]);
              const one = await adapter.routine(
                SCRATCH_DB,
                routine("function", "m5_price", "q integer"),
              );
              const two = await adapter.routine(
                SCRATCH_DB,
                routine("function", "m5_price", "q integer, note text"),
              );
              expect(one.params.map((p) => p.name)).toEqual(["q"]);
              expect(two.params.map((p) => p.name)).toEqual(["q", "note"]);
              expect(one.definition).toContain("SELECT q");
              expect(two.definition).toContain("SELECT q + 1");
              expect(one.version).not.toBe(two.version);
            } finally {
              await adapter.close();
            }
          });

          const matviewTest =
            "reports a materialized view's populated state and concurrent-refresh eligibility";
          test(matviewTest, async () => {
            const adapter = schemaAdapter();
            try {
              await raw(
                "CREATE TABLE m5_mv_base (id INT PRIMARY KEY)",
                "CREATE MATERIALIZED VIEW public.m5_mv AS SELECT id FROM m5_mv_base WITH NO DATA",
              );
              const empty = await adapter.view(SCRATCH_DB, ref("m5_mv"));
              expect(empty).toMatchObject({
                materialized: true,
                populated: false,
                canRefreshConcurrently: false,
              });
              const header = 'CREATE MATERIALIZED VIEW "public"."m5_mv" AS';
              expect(empty.definition).toStartWith(header);
              await raw("REFRESH MATERIALIZED VIEW m5_mv");
              const noIndex = await adapter.view(SCRATCH_DB, ref("m5_mv"));
              expect(noIndex).toMatchObject({ populated: true, canRefreshConcurrently: false });
              await raw("CREATE UNIQUE INDEX m5_mv_id ON m5_mv (id)");
              const ready = await adapter.view(SCRATCH_DB, ref("m5_mv"));
              expect(ready).toMatchObject({ populated: true, canRefreshConcurrently: true });
            } finally {
              await adapter.close();
            }
          });

          test("runDefinition refuses text that holds a second statement", async () => {
            const adapter = schemaAdapter();
            try {
              await raw("CREATE TABLE t (id INT)");
              for (const text of [
                "CREATE VIEW public.v AS SELECT 1; DROP TABLE t",
                "CREATE VIEW public.v AS SELECT 1; COMMIT; DROP TABLE t",
              ]) {
                await expect(
                  adapter.runDefinition(SCRATCH_DB, [text], false, null),
                ).rejects.toMatchObject({
                  code: "invalid_request",
                  message: "Write exactly one statement.",
                });
              }
              const [row] = await rawQuery(
                "SELECT to_regclass('public.t')::text AS t, to_regclass('public.v')::text AS v",
              );
              expect(row).toMatchObject({ t: "t", v: null });
            } finally {
              await adapter.close();
            }
          });

          test("runDefinition refuses a replace that changes the argument list", async () => {
            const adapter = schemaAdapter();
            try {
              const fn = (args: string, body: string) =>
                `CREATE OR REPLACE FUNCTION public.m5_g(${args}) RETURNS integer ` +
                `LANGUAGE sql AS '${body}'`;
              const bodies = async () =>
                (
                  await rawQuery(
                    "SELECT pg_get_function_identity_arguments(oid) AS args, prosrc AS body " +
                      "FROM pg_proc WHERE proname = 'm5_g' ORDER BY 1",
                  )
                ).map((r) => `${r.args}: ${r.body}`);
              await raw(fn("x integer", "SELECT x"));
              const guard = {
                schema: "public",
                kind: "function" as const,
                name: "m5_g",
                args: "x integer",
              };
              const changesArgs = {
                code: "invalid_request",
                message: "This changes the argument list. Create it as new, then drop the old one.",
              };
              const same = fn("x integer", "SELECT x + 1");
              expect(await adapter.runDefinition(SCRATCH_DB, [same], true, guard)).toEqual({
                applied: [same],
              });
              const added = fn("x text", "SELECT 1");
              await expect(
                adapter.runDefinition(SCRATCH_DB, [added], true, guard),
              ).rejects.toMatchObject(changesArgs);
              expect(await bodies()).toEqual(["x integer: SELECT x + 1"]);

              await raw(fn("x text", "SELECT 2"));
              const onto = fn("x text", "SELECT 3");
              await expect(
                adapter.runDefinition(SCRATCH_DB, [onto], true, guard),
              ).rejects.toMatchObject(changesArgs);
              expect(await bodies()).toEqual(["x integer: SELECT x + 1", "x text: SELECT 2"]);
            } finally {
              await adapter.close();
            }
          });
        }

        if (!pg) {
          test("runDefinition refuses a procedure that hides a second statement", async () => {
            const adapter = schemaAdapter();
            try {
              await raw("CREATE TABLE t (id INT)");
              const text = "CREATE PROCEDURE m5_smuggle() SELECT 1 AS `begin`; DROP TABLE t";
              await expect(
                adapter.runDefinition(SCRATCH_DB, [text], false, null),
              ).rejects.toMatchObject({
                code: "invalid_request",
                message: expect.stringMatching(
                  /^The server couldn't read this as exactly one statement: ./,
                ),
              });
              const tables = await rawQuery(
                "SELECT TABLE_NAME AS name FROM information_schema.TABLES " +
                  "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 't'",
              );
              expect(tables).toHaveLength(1);
              const routines = await rawQuery(
                "SELECT ROUTINE_NAME FROM information_schema.ROUTINES " +
                  "WHERE ROUTINE_SCHEMA = DATABASE() AND ROUTINE_NAME = 'm5_smuggle'",
              );
              expect(routines).toHaveLength(0);
            } finally {
              await adapter.close();
            }
          });
        }

        test("runDefinition runs single CREATE and DROP statements", async () => {
          const adapter = schemaAdapter();
          try {
            const statements = pg
              ? [
                  "CREATE VIEW public.m5_rd_v AS SELECT 1 AS x",
                  "CREATE PROCEDURE public.m5_rd_p() LANGUAGE sql AS 'SELECT 1'",
                  "CREATE FUNCTION public.m5_rd_f() RETURNS integer LANGUAGE sql AS 'SELECT 1'",
                  'DROP PROCEDURE "public"."m5_rd_p"()',
                ]
              : [
                  "CREATE VIEW m5_rd_v AS SELECT 1 AS x",
                  "CREATE PROCEDURE m5_rd_p() BEGIN SELECT 1; END",
                  "CREATE FUNCTION m5_rd_f() RETURNS INT DETERMINISTIC RETURN 1",
                  "DROP PROCEDURE `m5_rd_p`",
                ];
            for (const statement of statements) {
              const result = await adapter.runDefinition(SCRATCH_DB, [statement], false, null);
              expect(result).toEqual({ applied: [statement] });
            }
            expect((await adapter.view(SCRATCH_DB, ref("m5_rd_v"))).columns).toHaveLength(1);
            const created = await adapter.routine(SCRATCH_DB, routine("function", "m5_rd_f"));
            expect(created.ref.name).toBe("m5_rd_f");
            await expect(
              adapter.routine(SCRATCH_DB, routine("procedure", "m5_rd_p")),
            ).rejects.toMatchObject({ code: "not_found" });
          } finally {
            await adapter.close();
          }
        });

        /** The definitions service on fresh clients and sessions for the scratch database. */
        const withDefinitions = async <T>(
          readOnly: boolean,
          use: (service: DefinitionsService, query: QueryService) => Promise<T>,
        ): Promise<T> => {
          const scratch = { ...config(), database: SCRATCH_DB, readOnly };
          const ctx = { managed: true, readOnly };
          const adapter = createSchemaAdapter(scratch, bunSqlFactory, ctx);
          const query = createQueryService({
            resolve: async () => ({ config: scratch, ctx }),
            sessions: bunSessionFactory,
            history: createHistoryStore(openStore(":memory:")),
            now: Date.now,
          });
          const service = createDefinitionsService(
            {
              schema: (_target, run) => run(adapter, ctx, fixture.engine),
              invalidate: () => {},
              onInvalidate: () => {},
              onForget: () => {},
              forgetDatabase: (_target, db) => adapter.closeDatabase(db),
              resolve: async () => ({ config: scratch, ctx }),
            },
            query,
          );
          try {
            return await use(service, query);
          } finally {
            await query.closeAll();
            await adapter.close();
          }
        };
        const value = (text: string): RoutineValue => ({ kind: "value", text });
        const runOf = (routineRef: RoutineRef, values: RoutineValue[], statements: string[]) => ({
          routine: routineRef,
          values,
          runId: crypto.randomUUID(),
          tab: crypto.randomUUID(),
          maxRows: 100,
          statements,
        });
        /** Runs the routine with the statements its preview shows, as the form does. */
        const runRoutine = async (
          service: DefinitionsService,
          routineRef: RoutineRef,
          values: RoutineValue[],
        ) => {
          const request = { routine: routineRef, values };
          const { statements } = await service.routineStatement("t", SCRATCH_DB, request);
          return service.routineRun("t", SCRATCH_DB, runOf(routineRef, values, statements));
        };
        /** The first cell of the last result set. */
        const cellOf = (run: QueryRun) => {
          const rows = run.outcomes.filter((outcome) => outcome.kind === "rows").at(-1);
          if (rows?.kind !== "rows") throw new Error(`expected rows: ${JSON.stringify(run)}`);
          return rows.rows[0]?.[0];
        };

        if (pg) {
          test("runs the chosen overload", async () => {
            await raw(
              "CREATE FUNCTION public.m5_ov(q integer) RETURNS text " +
                "LANGUAGE sql AS $$SELECT 'integer'$$",
              "CREATE FUNCTION public.m5_ov(q bigint) RETURNS text " +
                "LANGUAGE sql AS $$SELECT 'bigint'$$",
              "CREATE FUNCTION public.m5_ov(q integer, note text) RETURNS text " +
                "LANGUAGE sql AS $$SELECT 'two'$$",
            );
            await withDefinitions(false, async (service) => {
              const cases: [string, RoutineValue[], string][] = [
                ["q integer", [value("5")], "integer"],
                ["q bigint", [value("5")], "bigint"],
                ["q integer, note text", [value("5"), value("x")], "two"],
              ];
              for (const [args, values, expected] of cases) {
                const ref = routine("function", "m5_ov", args);
                const run = await runRoutine(service, ref, values);
                expect(run.stopped).toBeNull();
                expect(cellOf(run)).toBe(expected);
              }
            });
          });

          test("refuses a run when the routine changed since the statement was shown", async () => {
            await raw(
              "CREATE FUNCTION public.m5_chg(q integer) RETURNS text " +
                "LANGUAGE sql AS $$SELECT 'old'$$",
            );
            await withDefinitions(false, async (service) => {
              const ref = routine("function", "m5_chg", null);
              const values = [value("5")];
              const shown = await service.routineStatement("t", SCRATCH_DB, {
                routine: ref,
                values,
              });
              await raw(
                "DROP FUNCTION public.m5_chg(integer)",
                "CREATE FUNCTION public.m5_chg(q bigint) RETURNS text " +
                  "LANGUAGE sql AS $$SELECT 'new'$$",
              );
              await expect(
                service.routineRun("t", SCRATCH_DB, runOf(ref, values, shown.statements)),
              ).rejects.toMatchObject({ code: "stale_design" });
            });
          });

          test("refuses a replace that changes the argument list", async () => {
            const fn = (args: string, body: string) =>
              `CREATE OR REPLACE FUNCTION public.m5_ra(${args}) RETURNS integer ` +
              `LANGUAGE sql AS '${body}'`;
            await raw(fn("x integer", "SELECT x"));
            await withDefinitions(false, async (service) => {
              const ref = routine("function", "m5_ra", "x integer");
              const { version } = await service.routine("t", SCRATCH_DB, ref);
              const replace = {
                op: "replace" as const,
                kind: "function" as const,
                schema: "public",
                name: "m5_ra",
                args: "x integer",
                text: fn("x text", "SELECT 1"),
                version,
                confirmed: true,
              };
              await expect(service.definitionApply("t", SCRATCH_DB, replace)).rejects.toMatchObject(
                {
                  code: "invalid_request",
                  message:
                    "This changes the argument list. Create it as new, then drop the old one.",
                },
              );
              const overloads = await rawQuery(
                "SELECT pg_get_function_identity_arguments(oid) AS args, prosrc AS body " +
                  "FROM pg_proc WHERE proname = 'm5_ra'",
              );
              expect(overloads).toEqual([{ args: "x integer", body: "SELECT x" }]);
            });
          });

          test("cancels a slow refresh", async () => {
            await raw(
              "CREATE MATERIALIZED VIEW public.m5_slow AS SELECT 1 AS x FROM pg_sleep(5) " +
                "WITH NO DATA",
            );
            await withDefinitions(false, async (service, query) => {
              const request = {
                ref: { schema: "public", table: "m5_slow" },
                concurrently: false,
                runId: crypto.randomUUID(),
                tab: crypto.randomUUID(),
              };
              const started = Date.now();
              const pending = service.viewRefresh("t", SCRATCH_DB, request);
              await Bun.sleep(1000);
              await query.cancel("t", request.runId);
              const run = await pending;
              expect(Date.now() - started).toBeLessThan(4000);
              expect(run.stopped).not.toBeNull();
              const view = await service.view("t", SCRATCH_DB, request.ref);
              expect(view.populated).toBe(false);
            });
          });
        }

        test("round-trips a value with quotes and backslashes through a function", async () => {
          await raw(
            pg
              ? "CREATE FUNCTION public.m5_echo(t text) RETURNS text LANGUAGE sql AS 'SELECT t'"
              : "CREATE FUNCTION m5_echo(t TEXT) RETURNS TEXT DETERMINISTIC RETURN t",
          );
          const text = `it's a \\ back\\\\slash "q"; -- done ü`;
          const echo = () =>
            withDefinitions(false, async (service) => {
              const ref = routine("function", "m5_echo", pg ? "t text" : null);
              const run = await runRoutine(service, ref, [value(text)]);
              expect(run.stopped).toBeNull();
              expect(cellOf(run)).toBe(text);
            });
          await echo();
          // New connections pick up the other string mode.
          const mode = pg ? "" : String((await rawQuery("SELECT @@GLOBAL.sql_mode AS m"))[0]?.m);
          const [other, restore] = pg
            ? [
                `ALTER DATABASE ${SCRATCH_DB} SET standard_conforming_strings = off`,
                `ALTER DATABASE ${SCRATCH_DB} RESET standard_conforming_strings`,
              ]
            : [
                "SET GLOBAL sql_mode = CONCAT(@@GLOBAL.sql_mode, ',NO_BACKSLASH_ESCAPES')",
                `SET GLOBAL sql_mode = '${mode}'`,
              ];
          await raw(other);
          try {
            await echo();
          } finally {
            await raw(restore);
          }
        });

        test("a writing function on a read-only connection fails and leaves no row", async () => {
          await raw(
            "CREATE TABLE m5_log (id INT)",
            pg
              ? "CREATE FUNCTION public.m5_write() RETURNS integer LANGUAGE sql " +
                  "AS 'INSERT INTO public.m5_log VALUES (1) RETURNING id'"
              : "CREATE FUNCTION m5_write() RETURNS INT DETERMINISTIC MODIFIES SQL DATA " +
                  "BEGIN INSERT INTO m5_log VALUES (1); RETURN 1; END",
            pg
              ? "CREATE PROCEDURE public.m5_wproc() LANGUAGE sql " +
                  "AS 'INSERT INTO public.m5_log VALUES (2)'"
              : "CREATE PROCEDURE m5_wproc() INSERT INTO m5_log VALUES (2)",
          );
          await withDefinitions(true, async (service) => {
            const write = routine("function", "m5_write");
            const run = await runRoutine(service, write, []);
            expect(run.stopped).toBe("error");
            expect(run.outcomes.some((outcome) => outcome.kind === "error")).toBe(true);
            await expect(
              runRoutine(service, routine("procedure", "m5_wproc"), []),
            ).rejects.toMatchObject({ code: "read_only" });
          });
          const [count] = await rawQuery("SELECT COUNT(*) AS n FROM m5_log");
          expect(Number(count?.n)).toBe(0);
        });

        test("create, replace and drop a view, function and procedure", async () => {
          const schemaName = pg ? "public" : null;
          const cases = pg
            ? [
                {
                  kind: "view" as const,
                  name: "m5_cv",
                  args: null,
                  create: "CREATE VIEW public.m5_cv AS SELECT 1 AS x",
                  replace: "CREATE VIEW public.m5_cv AS SELECT 1 AS x, 2 AS y",
                },
                {
                  kind: "function" as const,
                  name: "m5_cf",
                  args: "x integer",
                  create:
                    "CREATE FUNCTION public.m5_cf(x integer) RETURNS integer " +
                    "LANGUAGE sql AS 'SELECT x'",
                  replace:
                    "CREATE FUNCTION public.m5_cf(x integer) RETURNS integer " +
                    "LANGUAGE sql AS 'SELECT x + 2'",
                },
                {
                  kind: "procedure" as const,
                  name: "m5_cp",
                  args: "IN x integer",
                  create: "CREATE PROCEDURE public.m5_cp(x integer) LANGUAGE sql AS 'SELECT x'",
                  replace:
                    "CREATE PROCEDURE public.m5_cp(x integer) LANGUAGE sql AS 'SELECT x + 2'",
                },
              ]
            : [
                {
                  kind: "view" as const,
                  name: "m5_cv",
                  args: null,
                  create: "CREATE VIEW m5_cv AS SELECT 1 AS x",
                  replace: "CREATE VIEW m5_cv AS SELECT 1 AS x, 2 AS y",
                },
                {
                  kind: "function" as const,
                  name: "m5_cf",
                  args: null,
                  create: "CREATE FUNCTION m5_cf(x INT) RETURNS INT DETERMINISTIC RETURN x",
                  replace: "CREATE FUNCTION m5_cf(x INT) RETURNS INT DETERMINISTIC RETURN x + 2",
                },
                {
                  kind: "procedure" as const,
                  name: "m5_cp",
                  args: null,
                  create: "CREATE PROCEDURE m5_cp(x INT) BEGIN SELECT x; END",
                  replace: "CREATE PROCEDURE m5_cp(x INT) BEGIN SELECT x + 2; END",
                },
              ];
          await withDefinitions(false, async (service) => {
            for (const item of cases) {
              const read = () =>
                item.kind === "view"
                  ? service.view("t", SCRATCH_DB, { schema: schemaName, table: item.name })
                  : service.routine("t", SCRATCH_DB, routine(item.kind, item.name, item.args));
              const base = {
                kind: item.kind,
                schema: schemaName,
                args: null,
                version: null,
                confirmed: false,
              };
              const create = { ...base, op: "create" as const, name: null, text: item.create };
              expect(await service.definitionApply("t", SCRATCH_DB, create)).toEqual({
                applied: [item.create],
              });
              const first = await read();

              const replace = {
                ...base,
                op: "replace" as const,
                name: item.name,
                args: item.args,
                text: item.replace,
                version: first.version,
                confirmed: true,
              };
              const preview = await service.definitionPreview("t", SCRATCH_DB, replace);
              expect(preview.destructive).toBe(!pg && item.kind !== "view");
              const replaced = await service.definitionApply("t", SCRATCH_DB, replace);
              expect(replaced.applied).toEqual(preview.statements);
              const second = await read();
              expect(second.version).not.toBe(first.version);
              expect(JSON.stringify(second)).toContain(item.kind === "view" ? '"y"' : "x + 2");
              await expect(service.definitionApply("t", SCRATCH_DB, replace)).rejects.toMatchObject(
                { code: "stale_design" },
              );

              const drop = {
                ...base,
                op: "drop" as const,
                name: item.name,
                args: item.args,
                text: null,
                confirmed: true,
              };
              await service.definitionApply("t", SCRATCH_DB, drop);
              await expect(read()).rejects.toMatchObject({ code: "not_found" });
            }
          });
        });
      });
    });
  }

  test("classifies a closed port as unreachable", async () => {
    const base = configs.get("it-postgres");
    if (!base) throw new Error("it-postgres was not set up");
    const adapter = adapterFor({ ...base, port: await closedPort() });
    try {
      expect((await failure(() => adapter.info())).code).toBe("unreachable");
    } finally {
      await adapter.close();
    }
  });

  test("fails a require-TLS connection to a server without TLS as tls_failed", async () => {
    const base = configs.get("it-postgres");
    if (!base) throw new Error("it-postgres was not set up");
    const adapter = adapterFor({ ...base, tls: { mode: "require", ca: null } });
    try {
      expect((await failure(() => adapter.info())).code).toBe("tls_failed");
    } finally {
      await adapter.close();
    }
  });
});
