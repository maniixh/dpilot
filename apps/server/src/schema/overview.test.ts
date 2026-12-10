import { describe, expect, test } from "bun:test";
import type { ConnectionConfig } from "../connections/types.ts";
import type { AdapterContext } from "../engines/types.ts";
import { FakeSqlFactory } from "../testing/fake-sql.ts";
import { createMysqlSchemaAdapter } from "./mysql-schema.ts";
import { defaultText } from "./overview.ts";
import { createPostgresSchemaAdapter } from "./postgres-schema.ts";
import { overviewVersion } from "./version.ts";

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

const names = (count: number) => Array.from({ length: count }, (_, i) => `t${i}`);

function pgColumn(relation: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    relation,
    name,
    type: "integer",
    nullable: false,
    defaultSql: null,
    generated: "",
    identity: "",
    comment: null,
    collation: null,
    collationSchema: null,
    domainOfArray: false,
    standardStrings: true,
    ...extra,
  };
}

function pgIndex(relation: string, name: string, ord: number, column: string) {
  return {
    relation,
    name,
    unique: true,
    method: "btree",
    predicate: null,
    keyCount: 2,
    totalCount: 2,
    ord,
    column,
    definition: column,
    descending: false,
    nullsFirst: false,
    defaultOpclass: true,
    customCollation: false,
    hasOptions: false,
    nullsNotDistinct: false,
    constraintType: null,
  };
}

function pgForeignKey(table: string, ord: number, column: string, refColumn: string) {
  return {
    name: `${table}_parent_fk`,
    fromSchema: "public",
    fromTable: table,
    refSchema: "public",
    refTable: "t0",
    column,
    refColumn,
    ord,
    onUpdate: "a",
    onDelete: "c",
    fkOddities: false,
  };
}

/** A PostgreSQL schema of `count` tables, each with two columns, a key, an index and an FK. */
function pgSchema(count: number): FakeSqlFactory {
  const fake = new FakeSqlFactory();
  const tables = names(count);
  fake.respond(/current_setting\('server_version'\)/, [
    { version: "17.2", tables: count, columns: count * 2 },
  ]);
  fake.respond(
    /obj_description\(c\.oid, 'pg_class'\)/,
    tables.map((name) => ({ name, kind: "r", comment: `${name} rows` })),
  );
  fake.respond(
    /standard_conforming_strings/,
    tables.flatMap((name) => [
      pgColumn(name, "id"),
      pgColumn(name, "code", {
        type: "text",
        nullable: true,
        defaultSql: "'it''s'::text",
        comment: "the code",
      }),
    ]),
  );
  fake.respond(
    /contype = 'p'/,
    tables.map((name) => ({ relation: name, name: `${name}_pkey`, ord: 1, column: "id" })),
  );
  fake.respond(
    /FROM pg_index i/,
    tables.flatMap((name) => [
      pgIndex(name, `${name}_uq`, 1, "id"),
      pgIndex(name, `${name}_uq`, 2, "code"),
    ]),
  );
  fake.respond(
    /contype = 'f'/,
    tables.flatMap((name) => [
      pgForeignKey(name, 1, "id", "id"),
      pgForeignKey(name, 2, "code", "code"),
    ]),
  );
  return fake;
}

function mysqlColumn(relation: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    relation,
    name,
    type: "int",
    dataType: "int",
    nullable: "NO",
    defaultValue: null,
    extra: "",
    comment: "",
    collation: null,
    generation: null,
    ...extra,
  };
}

function mysqlIndex(relation: string, indexName: string, seq: number, column: string) {
  return {
    relation,
    indexName,
    nonUnique: indexName === "PRIMARY" ? 0 : 1,
    seq,
    column,
    collation: "A",
    subPart: null,
    indexType: "BTREE",
    comment: "",
    expression: null,
    visible: "YES",
  };
}

function mysqlSchema(count: number): FakeSqlFactory {
  const fake = new FakeSqlFactory();
  const tables = names(count);
  fake.respond(/COUNT\(\*\) FROM information_schema\.COLUMNS/, [
    { version: "8.4.3", tables: count + 1, columns: count * 2 + 1 },
  ]);
  fake.respond(/FROM information_schema\.TABLES WHERE TABLE_SCHEMA = \? ORDER BY/, [
    ...tables.map((name) => ({ name, type: "BASE TABLE", comment: `${name} rows` })),
    { name: "v_all", type: "VIEW", comment: "VIEW" },
  ]);
  fake.respond(/GENERATION_EXPRESSION/, [
    ...tables.flatMap((name) => [
      mysqlColumn(name, "id"),
      mysqlColumn(name, "code", {
        type: "varchar(20)",
        dataType: "varchar",
        nullable: "YES",
        defaultValue: "it's",
        comment: "the code",
      }),
    ]),
    mysqlColumn("v_all", "id"),
  ]);
  fake.respond(
    /information_schema\.STATISTICS/,
    tables.flatMap((name) => [
      mysqlIndex(name, "PRIMARY", 1, "id"),
      mysqlIndex(name, "by_code", 1, "code"),
    ]),
  );
  fake.respond(
    /KEY_COLUMN_USAGE/,
    tables.map((name) => ({
      name: `${name}_parent_fk`,
      fromSchema: "app",
      fromTable: name,
      ord: 1,
      column: "id",
      refSchema: "app",
      refTable: "t0",
      refColumn: "id",
      onUpdate: "NO ACTION",
      onDelete: "CASCADE",
    })),
  );
  return fake;
}

describe("overview", () => {
  test("reads columns, keys and comments in a fixed number of queries", async () => {
    const counts: number[] = [];
    for (const count of [1, 50]) {
      const fake = pgSchema(count);
      const adapter = createPostgresSchemaAdapter(pgConfig, fake.factory, ctx);
      const overview = await adapter.overview("app", "public");
      expect(overview.tables).toHaveLength(count);
      counts.push(fake.calls.length);
      const { version, ...rest } = overview;
      expect(version).toBe(await overviewVersion(rest));
      if (count === 50) {
        expect(overview.db).toBe("app");
        expect(overview.schema).toBe("public");
        expect(overview.serverVersion).toBe("17.2");
        expect(overview.tables[1]).toEqual({
          schema: "public",
          name: "t1",
          kind: "table",
          comment: "t1 rows",
          columns: [
            { name: "id", type: "integer", nullable: false, default: null, comment: "", pk: 1 },
            {
              name: "code",
              type: "text",
              nullable: true,
              default: "'it''s'",
              comment: "the code",
              pk: null,
            },
          ],
          indexes: [
            { name: "t1_pkey", columns: ["id"], unique: true, primary: true },
            { name: "t1_uq", columns: ["id", "code"], unique: true, primary: false },
          ],
        });
        expect(overview.foreignKeys[1]).toEqual({
          name: "t1_parent_fk",
          schema: "public",
          table: "t1",
          columns: ["id", "code"],
          refSchema: "public",
          refTable: "t0",
          refColumns: ["id", "code"],
          onDelete: "cascade",
          onUpdate: "no_action",
        });
        // Every catalog read is for the whole schema, never for one table.
        for (const call of fake.calls) expect(call.params).toEqual(["public"]);
      }
    }
    expect(counts[0]).toBe(counts[1]);

    const mysqlCounts: number[] = [];
    for (const count of [1, 50]) {
      const fake = mysqlSchema(count);
      const adapter = createMysqlSchemaAdapter(mysqlConfig, fake.factory, ctx);
      const overview = await adapter.overview("app", null);
      expect(overview.tables).toHaveLength(count + 1);
      mysqlCounts.push(fake.calls.length);
      if (count === 50) {
        expect(overview.schema).toBeNull();
        expect(overview.serverVersion).toBe("8.4.3");
        expect(overview.tables[1]).toEqual({
          schema: null,
          name: "t1",
          kind: "table",
          comment: "t1 rows",
          columns: [
            { name: "id", type: "int", nullable: false, default: null, comment: "", pk: 1 },
            {
              name: "code",
              type: "varchar(20)",
              nullable: true,
              default: "'it''s'",
              comment: "the code",
              pk: null,
            },
          ],
          indexes: [
            { name: "PRIMARY", columns: ["id"], unique: true, primary: true },
            { name: "by_code", columns: ["code"], unique: false, primary: false },
          ],
        });
        const view = overview.tables.find((table) => table.name === "v_all");
        expect(view).toMatchObject({ kind: "view", comment: "", indexes: [] });
        expect(overview.foreignKeys[1]).toEqual({
          name: "t1_parent_fk",
          schema: null,
          table: "t1",
          columns: ["id"],
          refSchema: null,
          refTable: "t0",
          refColumns: ["id"],
          onDelete: "cascade",
          onUpdate: "no_action",
        });
      }
    }
    expect(mysqlCounts[0]).toBe(mysqlCounts[1]);
  });

  test("answers unsupported past 2,000 tables", async () => {
    const fake = pgSchema(1);
    fake.respond(/current_setting\('server_version'\)/, [
      { version: "17.2", tables: 2001, columns: 4002 },
    ]);
    const adapter = createPostgresSchemaAdapter(pgConfig, fake.factory, ctx);
    await expect(adapter.overview("app", "public")).rejects.toMatchObject({
      code: "unsupported",
    });
    // Nothing past the counts is read.
    expect(fake.calls).toHaveLength(1);

    const columns = pgSchema(1);
    columns.respond(/current_setting\('server_version'\)/, [
      { version: "17.2", tables: 2000, columns: 50_001 },
    ]);
    const wide = createPostgresSchemaAdapter(pgConfig, columns.factory, ctx);
    await expect(wide.overview("app", "public")).rejects.toMatchObject({ code: "unsupported" });

    const mysql = mysqlSchema(1);
    mysql.respond(/COUNT\(\*\) FROM information_schema\.COLUMNS/, [
      { version: "8.4.3", tables: 2001, columns: 10 },
    ]);
    const mysqlAdapter = createMysqlSchemaAdapter(mysqlConfig, mysql.factory, ctx);
    await expect(mysqlAdapter.overview("app", null)).rejects.toMatchObject({
      code: "unsupported",
    });
    expect(mysql.calls).toHaveLength(1);
  });

  test("a partitioned table shows once, with its one foreign key", async () => {
    // Two tables: `orders` is partitioned into orders_1 and orders_2, and `lines` references
    // it. The catalog also holds the partitions and the FKs PostgreSQL clones onto them.
    const fake = pgSchema(0);
    const parts = ["orders_1", "orders_2"];
    type Rows = Record<string, unknown>[];
    // The filtered pattern is added last, so it wins when the query filters.
    const respondBoth = (pattern: RegExp, filtered: RegExp, all: Rows, kept: Rows) => {
      fake.respond(pattern, all);
      fake.respond(filtered, kept);
    };
    respondBoth(
      /current_setting\('server_version'\)/,
      /server_version[\s\S]*NOT c\.relispartition[\s\S]*NOT c\.relispartition/,
      [{ version: "17.2", tables: 4, columns: 4 }],
      [{ version: "17.2", tables: 2, columns: 2 }],
    );
    const tableRows = [
      { name: "lines", kind: "r", comment: null },
      { name: "orders", kind: "p", comment: null },
    ];
    respondBoth(
      /obj_description\(c\.oid, 'pg_class'\)/,
      /obj_description\(c\.oid, 'pg_class'\)[\s\S]*NOT c\.relispartition/,
      [...tableRows, ...parts.map((name) => ({ name, kind: "r", comment: null }))],
      tableRows,
    );
    const columnRows = ["lines", "orders"].map((name) => pgColumn(name, "id"));
    respondBoth(
      /standard_conforming_strings/,
      /standard_conforming_strings[\s\S]*NOT c\.relispartition/,
      [...columnRows, ...parts.map((name) => pgColumn(name, "id"))],
      columnRows,
    );
    const key = { ...pgForeignKey("lines", 1, "id", "id"), refTable: "orders" };
    respondBoth(
      /contype = 'f'/,
      /contype = 'f'[\s\S]*con\.conparentid = 0/,
      [key, ...parts.map((name) => ({ ...key, name: `lines_${name}_fk`, refTable: name }))],
      [key],
    );
    const adapter = createPostgresSchemaAdapter(pgConfig, fake.factory, ctx);
    const overview = await adapter.overview("app", "public");
    expect(overview.tables.map((table) => table.name)).toEqual(["lines", "orders"]);
    expect(overview.foreignKeys.map((fk) => [fk.name, fk.refTable])).toEqual([
      ["lines_parent_fk", "orders"],
    ]);
    const indexSql = fake.calls.find((call) => /FROM pg_index i/.test(call.text))?.text ?? "";
    expect(indexSql).toContain("NOT c.relispartition");
  });

  test("routines summary omits bodies unless asked", async () => {
    const fake = new FakeSqlFactory();
    fake.respond(/pg_get_viewdef/, [
      { name: "recent", kind: "v", options: null, definition: " SELECT 1 AS x;" },
      { name: "totals", kind: "m", options: null, definition: " SELECT 2 AS y;" },
    ]);
    fake.respond(/FROM pg_proc p/, [
      {
        name: "price",
        kind: "f",
        args: "qty integer",
        signature: "qty integer DEFAULT 1",
        returns: "numeric",
        comment: "the price",
        definition: null,
      },
      {
        name: "touch",
        kind: "p",
        args: "",
        signature: "",
        returns: null,
        comment: null,
        definition: null,
      },
    ]);
    const adapter = createPostgresSchemaAdapter(pgConfig, fake.factory, ctx);
    const summary = await adapter.routinesSummary("app", "public", false);
    expect(summary).toEqual({
      views: [
        {
          name: "recent",
          materialized: false,
          definition: 'CREATE VIEW "public"."recent" AS\n SELECT 1 AS x;',
        },
        {
          name: "totals",
          materialized: true,
          definition: 'CREATE MATERIALIZED VIEW "public"."totals" AS\n SELECT 2 AS y;',
        },
      ],
      routines: [
        {
          ref: { schema: "public", kind: "function", name: "price", args: "qty integer" },
          signature: "qty integer DEFAULT 1",
          returns: "numeric",
          comment: "the price",
          definition: null,
        },
        {
          ref: { schema: "public", kind: "procedure", name: "touch", args: "" },
          signature: "",
          returns: null,
          comment: "",
          definition: null,
        },
      ],
    });
    const lean = fake.calls.find((call) => /FROM pg_proc p/.test(call.text));
    expect(lean?.text).not.toContain("pg_get_functiondef");

    fake.respond(/pg_get_functiondef/, [
      {
        name: "price",
        kind: "f",
        args: "qty integer",
        signature: "qty integer",
        returns: "numeric",
        comment: null,
        definition: "CREATE FUNCTION public.price ...",
      },
    ]);
    const full = await adapter.routinesSummary("app", "public", true);
    expect(full.routines[0]?.definition).toBe("CREATE FUNCTION public.price ...");

    const mysql = new FakeSqlFactory();
    mysql.respond(/information_schema\.VIEWS/, [{ name: "recent", definition: "select 1" }]);
    mysql.respond(/information_schema\.PARAMETERS/, [
      {
        name: "bump",
        type: "PROCEDURE",
        mode: "IN",
        param: "min_total",
        dataType: "decimal(10,2)",
      },
      { name: "bump", type: "PROCEDURE", mode: "OUT", param: "how_many", dataType: "int" },
      // A function and a procedure may share a name; each gets its own list.
      { name: "one", type: "PROCEDURE", mode: "IN", param: "x", dataType: "text" },
      { name: "one", type: "FUNCTION", mode: "IN", param: "x", dataType: "int" },
    ]);
    mysql.respond(/information_schema\.ROUTINES/, [
      { name: "bump", type: "PROCEDURE", returns: null, comment: "", definition: null },
      { name: "one", type: "FUNCTION", returns: "int", comment: "one", definition: null },
    ]);
    const mysqlAdapter = createMysqlSchemaAdapter(mysqlConfig, mysql.factory, ctx);
    expect(await mysqlAdapter.routinesSummary("app", null, false)).toEqual({
      views: [{ name: "recent", materialized: false, definition: "select 1" }],
      routines: [
        {
          ref: { schema: null, kind: "procedure", name: "bump", args: null },
          signature: "IN min_total decimal(10,2), OUT how_many int",
          returns: null,
          comment: "",
          definition: null,
        },
        {
          ref: { schema: null, kind: "function", name: "one", args: null },
          signature: "x int",
          returns: "int",
          comment: "one",
          definition: null,
        },
      ],
    });
    const routines = mysql.calls.find((call) => /information_schema\.ROUTINES/.test(call.text));
    expect(routines?.text).not.toContain("ROUTINE_DEFINITION");
    mysql.respond(/ROUTINE_DEFINITION/, [
      { name: "one", type: "FUNCTION", returns: "int", comment: "", definition: "RETURN 1" },
    ]);
    const withBodies = await mysqlAdapter.routinesSummary("app", null, true);
    expect(withBodies.routines[0]?.definition).toBe("RETURN 1");
  });

  test("the summary reads every routine's parameters in a fixed number of queries", async () => {
    const counts: number[] = [];
    for (const count of [1, 50]) {
      const fake = new FakeSqlFactory();
      const routines = names(count);
      fake.respond(
        /information_schema\.PARAMETERS/,
        routines.map((name) => ({
          name,
          type: "FUNCTION",
          mode: null,
          param: "x",
          dataType: "int",
        })),
      );
      fake.respond(
        /information_schema\.ROUTINES/,
        routines.map((name) => ({
          name,
          type: "FUNCTION",
          returns: "int",
          comment: "",
          definition: null,
        })),
      );
      const adapter = createMysqlSchemaAdapter(mysqlConfig, fake.factory, ctx);
      const summary = await adapter.routinesSummary("app", null, false);
      expect(summary.routines.map((routine) => routine.signature)).toEqual(
        routines.map(() => "x int"),
      );
      counts.push(fake.calls.length);
    }
    expect(counts[0]).toBe(counts[1]);
  });

  test("MySQL tables that differ only in case keep one order and one version", async () => {
    const read = async (order: string[]) => {
      const fake = mysqlSchema(1);
      fake.respond(
        /FROM information_schema\.TABLES WHERE TABLE_SCHEMA = \? ORDER BY/,
        order.map((name) => ({ name, type: "BASE TABLE", comment: "" })),
      );
      return createMysqlSchemaAdapter(mysqlConfig, fake.factory, ctx).overview("app", null);
    };
    const one = await read(["users", "Users", "t0"]);
    const other = await read(["Users", "users", "t0"]);
    expect(one.tables.map((table) => table.name)).toEqual(["Users", "t0", "users"]);
    expect(other.version).toBe(one.version);
    // The catalog is asked for a binary order too.
    const fake = mysqlSchema(1);
    await createMysqlSchemaAdapter(mysqlConfig, fake.factory, ctx).overview("app", null);
    const ordered = fake.calls.filter((call) => /ORDER BY/.test(call.text));
    expect(ordered.length).toBeGreaterThan(0);
    for (const call of ordered) expect(call.text).toContain("ORDER BY CAST(");
  });

  test("defaultText shows a default the way SQL would write it", () => {
    expect(defaultText({ kind: "none" })).toBeNull();
    expect(defaultText({ kind: "null" })).toBe("NULL");
    expect(defaultText({ kind: "literal", text: "it's" })).toBe("'it''s'");
    expect(defaultText({ kind: "expression", sql: "now()" })).toBe("now()");
  });
});
