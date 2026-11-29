import { describe, expect, test } from "bun:test";
import type { TableDesign, TableDraft } from "@dpilot/shared";
import type { ConnectionConfig } from "../connections/types.ts";
import { TargetError } from "../engines/types.ts";
import { driverError, FakeSqlFactory } from "../testing/fake-sql.ts";
import { diff } from "./design-diff.ts";
import {
  createMysqlSchemaAdapter,
  type MysqlColumnRow,
  type MysqlIndexRow,
  mysqlColumn,
  mysqlDefault,
  mysqlKeys,
} from "./mysql-schema.ts";
import {
  createPostgresSchemaAdapter,
  type PostgresColumnRow,
  type PostgresForeignKeyRow,
  type PostgresIndexRow,
  parseFulltext,
  postgresColumn,
  postgresConstraints,
  postgresDefault,
  postgresForeignKeys,
  postgresIndexes,
} from "./postgres-schema.ts";
import { SchemaError } from "./types.ts";

function mysqlRow(extra: Partial<MysqlColumnRow>): MysqlColumnRow {
  return {
    name: "c",
    type: "varchar(20)",
    dataType: "varchar",
    nullable: "YES",
    defaultValue: null,
    extra: "",
    comment: "",
    collation: null,
    generation: null,
    ...extra,
  };
}

function pgRow(extra: Partial<PostgresColumnRow>): PostgresColumnRow {
  return {
    name: "c",
    type: "character varying(20)",
    nullable: true,
    defaultSql: null,
    generated: "",
    identity: "",
    comment: null,
    collation: null,
    collationSchema: null,
    domainOfArray: null,
    standardStrings: true,
    ...extra,
  };
}

describe("MySQL column mapping", () => {
  test("reads DEFAULT_GENERATED with ON UPDATE as an expression default plus onUpdate", () => {
    const column = mysqlColumn(
      mysqlRow({
        type: "timestamp",
        dataType: "timestamp",
        defaultValue: "CURRENT_TIMESTAMP",
        extra: "DEFAULT_GENERATED on update CURRENT_TIMESTAMP",
        nullable: "NO",
      }),
      "mysql",
    );
    expect(column.default).toEqual({ kind: "expression", sql: "CURRENT_TIMESTAMP" });
    expect(column.onUpdate).toBe("CURRENT_TIMESTAMP");
    expect(column.nullable).toBe(false);
  });

  test("reads a plain MySQL default as a literal and none for NULL", () => {
    expect(mysqlDefault(mysqlRow({ defaultValue: "a'b" }), "mysql")).toEqual({
      kind: "literal",
      text: "a'b",
    });
    expect(mysqlDefault(mysqlRow({}), "mysql")).toEqual({ kind: "none" });
  });

  test("tells MariaDB literals from expressions", () => {
    const read = (defaultValue: string) => mysqlDefault(mysqlRow({ defaultValue }), "mariadb");
    expect(read("'abc'")).toEqual({ kind: "literal", text: "abc" });
    expect(read("'it\\'s \\\\ x'")).toEqual({ kind: "literal", text: "it's \\ x" });
    expect(read("'it''s'")).toEqual({ kind: "literal", text: "it's" });
    expect(read("current_timestamp()")).toEqual({ kind: "expression", sql: "current_timestamp()" });
    expect(read("NULL")).toEqual({ kind: "none" });
    expect(read("-1.5")).toEqual({ kind: "literal", text: "-1.5" });
  });

  test("reads auto-increment, generated, invisible and collation", () => {
    const auto = mysqlColumn(
      mysqlRow({ type: "int unsigned", dataType: "int", extra: "auto_increment" }),
      "mysql",
    );
    expect(auto.autoIncrement).toBe("auto_increment");
    expect(auto.editable).toBe(true);
    const generated = mysqlColumn(
      mysqlRow({
        extra: "VIRTUAL GENERATED INVISIBLE",
        generation: "upper(`a`)",
        collation: "utf8mb4_bin",
      }),
      "mysql",
    );
    expect(generated.generated).toEqual({ kind: "virtual", expression: "upper(`a`)" });
    expect(generated.invisible).toBe(true);
    expect(generated.collation).toBe("utf8mb4_bin");
  });

  test("makes spatial and compressed columns non-editable", () => {
    const spatial = mysqlColumn(mysqlRow({ type: "geometry", dataType: "geometry" }), "mysql");
    expect(spatial.editable).toBe(false);
    expect(spatial.reason).toContain("Spatial");
    const compressed = mysqlColumn(mysqlRow({ type: "text /*M!100301 COMPRESSED*/" }), "mariadb");
    expect(compressed.editable).toBe(false);
  });
});

function keyRow(extra: Partial<MysqlIndexRow>): MysqlIndexRow {
  return {
    indexName: "idx",
    nonUnique: 1,
    seq: 1,
    column: "a",
    collation: "A",
    subPart: null,
    indexType: "BTREE",
    comment: "",
    expression: null,
    visible: null,
    ...extra,
  };
}

describe("MySQL key mapping", () => {
  test("splits the primary key from indexes and keeps prefix, order and kind", () => {
    const { primaryKey, indexes } = mysqlKeys("mysql", [
      keyRow({ indexName: "PRIMARY", nonUnique: 0, seq: 2, column: "b" }),
      keyRow({ indexName: "PRIMARY", nonUnique: 0, seq: 1, column: "a" }),
      keyRow({ indexName: "u", nonUnique: 0, column: "n", collation: "D", subPart: 10 }),
      keyRow({ indexName: "ft", indexType: "FULLTEXT", collation: null }),
      keyRow({ indexName: "fn", column: null, expression: "lower(`n`)", visible: "NO" }),
    ]);
    expect(primaryKey).toEqual({ name: null, columns: ["a", "b"] });
    const byName = Object.fromEntries(indexes.map((index) => [index.name, index]));
    expect(byName.u).toMatchObject({
      unique: true,
      parts: [{ column: "n", direction: "desc", length: 10 }],
      editable: true,
    });
    expect(byName.ft).toMatchObject({ method: "fulltext", editable: true });
    expect(byName.fn?.parts).toEqual([{ expression: "lower(`n`)" }]);
    expect(byName.fn?.editable).toBe(false);
  });
});

describe("Postgres column mapping", () => {
  test("reads a quoted default with a cast as a literal", () => {
    expect(postgresDefault("'x''y'::character varying", true)).toEqual({
      kind: "literal",
      text: "x'y",
    });
    expect(postgresDefault("'a\\\\b'", false)).toEqual({ kind: "literal", text: "a\\b" });
    expect(postgresDefault("E'a\\\\b'", true)).toEqual({ kind: "literal", text: "a\\b" });
    expect(postgresDefault("0", true)).toEqual({ kind: "literal", text: "0" });
    expect(postgresDefault("now()", true)).toEqual({ kind: "expression", sql: "now()" });
    expect(postgresDefault("'a'::text || 'b'::text", true).kind).toBe("expression");
    expect(postgresDefault("NULL::integer", true)).toEqual({ kind: "null" });
  });

  test("reads nextval as a sequence and identity by kind", () => {
    const serial = postgresColumn(
      pgRow({ type: "integer", nullable: false, defaultSql: "nextval('t_id_seq'::regclass)" }),
    );
    expect(serial.autoIncrement).toBe("sequence");
    expect(serial.default).toEqual({ kind: "expression", sql: "nextval('t_id_seq'::regclass)" });
    expect(postgresColumn(pgRow({ type: "integer", identity: "a" })).autoIncrement).toBe(
      "identity_always",
    );
    expect(postgresColumn(pgRow({ type: "integer", identity: "d" })).autoIncrement).toBe(
      "identity_by_default",
    );
  });

  test("reads stored generated expressions", () => {
    const column = postgresColumn(
      pgRow({ generated: "s", defaultSql: "(a + 1)", type: "integer" }),
    );
    expect(column.generated).toEqual({ kind: "stored", expression: "(a + 1)" });
    expect(column.default).toEqual({ kind: "none" });
  });

  test("makes unrepresentable columns non-editable", () => {
    const domain = postgresColumn(pgRow({ type: "int_list", domainOfArray: true }));
    expect(domain.editable).toBe(false);
    const unknown = postgresColumn(pgRow({ type: "weird_type" }));
    expect(unknown.editable).toBe(false);
    expect(postgresColumn(pgRow({ type: "weird_type" }), new Set(["weird_type"])).editable).toBe(
      true,
    );
  });
});

function indexRow(extra: Partial<PostgresIndexRow>): PostgresIndexRow {
  return {
    name: "idx",
    unique: false,
    method: "btree",
    predicate: null,
    keyCount: 1,
    totalCount: 1,
    ord: 1,
    column: "a",
    definition: "a",
    descending: false,
    nullsFirst: false,
    defaultOpclass: true,
    customCollation: false,
    hasOptions: false,
    nullsNotDistinct: false,
    constraintType: null,
    ...extra,
  };
}

describe("Postgres index mapping", () => {
  test("recognises the full-text expressions the builder writes", () => {
    expect(parseFulltext("to_tsvector('english'::regconfig, title)")).toEqual({
      config: "english",
      columns: ["title"],
    });
    expect(
      parseFulltext(
        "to_tsvector('simple'::regconfig, ((coalesce(title, ''::text) || ' '::text) || coalesce(\"Body\", ''::text)))",
      ),
    ).toBeNull();
    expect(
      parseFulltext(
        "to_tsvector('simple'::regconfig, coalesce(title, ''::text) || ' '::text || coalesce(\"Body\", ''::text))",
      ),
    ).toEqual({ config: "simple", columns: ["title", "Body"] });
    expect(parseFulltext("lower(title)")).toBeNull();
  });

  test("maps a gin full-text index, and flags indexes it cannot rebuild", () => {
    const [fulltext, partial, include, expression] = postgresIndexes([
      indexRow({
        name: "ft",
        method: "gin",
        column: null,
        definition: "to_tsvector('english'::regconfig, title)",
        nullsFirst: null,
        descending: false,
      }),
      indexRow({ name: "p", predicate: "(a > 1)" }),
      indexRow({ name: "inc", totalCount: 2 }),
      indexRow({
        name: "ex",
        column: null,
        definition: "lower((n)::text)",
        descending: true,
        nullsFirst: true,
      }),
    ]);
    expect(fulltext).toMatchObject({
      method: "fulltext",
      fulltextConfig: "english",
      parts: [{ column: "title", direction: "asc", length: null }],
      editable: true,
    });
    expect(partial?.editable).toBe(false);
    expect(partial?.reason).toContain("Partial");
    expect(include?.editable).toBe(false);
    expect(expression).toMatchObject({
      editable: false,
      parts: [{ expression: "lower((n)::text)" }],
    });
    expect(expression?.reason).toContain("Descending expression");
  });

  test("flags indexes whose collation, storage parameters or expression order would be lost", () => {
    const [plain, collated, options, descending, nulls] = postgresIndexes([
      indexRow({ name: "p", column: null, definition: "lower((n)::text)", nullsFirst: false }),
      indexRow({ name: "c", customCollation: true }),
      indexRow({ name: "o", hasOptions: true }),
      indexRow({ name: "d", column: null, definition: "lower(n)", descending: true }),
      indexRow({ name: "n", column: null, definition: "lower(n)", nullsFirst: true }),
    ]);
    expect(plain?.editable).toBe(true);
    expect(collated?.reason).toContain("collation");
    expect(options?.reason).toContain("storage parameters");
    expect(descending?.editable).toBe(false);
    expect(nulls?.editable).toBe(false);
  });
});

function fkRow(extra: Partial<PostgresForeignKeyRow>): PostgresForeignKeyRow {
  return {
    name: "fk",
    fromSchema: "public",
    fromTable: "t",
    refSchema: "public",
    refTable: "p",
    column: "a",
    refColumn: "id",
    ord: 1,
    onUpdate: "a",
    onDelete: "a",
    fkOddities: false,
    ...extra,
  };
}

describe("Postgres constraint attributes the builder cannot rebuild", () => {
  test("foreign keys with deferral, match type or validation options are read-only", () => {
    const [plain, odd] = postgresForeignKeys([fkRow({}), fkRow({ name: "odd", fkOddities: true })]);
    expect(plain).toMatchObject({ editable: true, reason: null });
    expect(odd?.editable).toBe(false);
    expect(odd?.reason).toContain("SQL editor");
  });

  test("checks that are NO INHERIT or NOT VALID are read-only", () => {
    const row = (name: string, checkOddities: boolean) => ({
      name,
      type: "c",
      expression: "(a > 0)",
      ord: 1,
      column: "a",
      checkOddities,
    });
    const { checks } = postgresConstraints([row("ok", false), row("odd", true)], "t");
    expect(checks.map((check) => [check.name, check.editable])).toEqual([
      ["ok", true],
      ["odd", false],
    ]);
    expect(checks[1]?.reason).toContain("SQL editor");
  });
});

describe("MySQL 8 information_schema quirks", () => {
  const binary = (defaultValue: string, dataType = "binary") =>
    mysqlRow({ type: `${dataType}(3)`, dataType, defaultValue });

  test("decodes hex binary defaults, or makes them read-only when not text", () => {
    expect(mysqlDefault(binary("0x6162"), "mysql")).toEqual({ kind: "literal", text: "ab" });
    expect(mysqlDefault(binary("0x78790000", "varbinary"), "mysql")).toEqual({
      kind: "literal",
      text: "xy\0\0",
    });
    expect(mysqlColumn(binary("0x6162"), "mysql").editable).toBe(true);
    const invalid = mysqlColumn(binary("0xff00"), "mysql");
    expect(invalid.editable).toBe(false);
    expect(invalid.reason).toContain("SQL editor");
    expect(mysqlDefault(mysqlRow({ defaultValue: "0x6162" }), "mysql")).toEqual({
      kind: "literal",
      text: "0x6162",
    });
  });

  test("unescapes backslash-escaped quotes in expressions on MySQL only", () => {
    const generated = "concat(`e`,_latin1\\'x\\\\\\'y\\')";
    const expected = "concat(`e`,_latin1'x\\'y')";
    const defaults = mysqlRow({
      defaultValue: "concat(_latin1\\'a\\',_latin1\\'b\\')",
      extra: "DEFAULT_GENERATED",
    });
    expect(mysqlDefault(defaults, "mysql")).toEqual({
      kind: "expression",
      sql: "concat(_latin1'a',_latin1'b')",
    });
    expect(
      mysqlColumn(mysqlRow({ extra: "STORED GENERATED", generation: generated }), "mysql").generated
        ?.expression,
    ).toBe(expected);
    expect(
      mysqlColumn(mysqlRow({ extra: "STORED GENERATED", generation: generated }), "mariadb")
        .generated?.expression,
    ).toBe(generated);
    const { indexes } = mysqlKeys("mysql", [keyRow({ column: null, expression: generated })]);
    expect(indexes[0]?.parts).toEqual([{ expression: expected }]);
  });

  test("a descending functional key part can't be rebuilt", () => {
    const { indexes } = mysqlKeys("mysql", [
      keyRow({ column: null, expression: "lower(`n`)", collation: "D" }),
    ]);
    expect(indexes[0]?.editable).toBe(false);
  });
});
const config: ConnectionConfig = {
  engine: "mysql",
  host: "h",
  port: 1,
  username: "u",
  password: "p",
  database: null,
  tls: { mode: "off", ca: null },
  readOnly: false,
};
const ctx = { managed: false, readOnly: false };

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

describe("schema adapters", () => {
  test("a MySQL design uses bound parameters and diffs to nothing against its own draft", async () => {
    const fake = new FakeSqlFactory();
    fake.respond(/SELECT VERSION/, [{ version: "8.4.0" }]);
    fake.respond(/information_schema\.TABLES/, [
      {
        type: "BASE TABLE",
        engine: "InnoDB",
        collation: "utf8mb4_bin",
        autoIncrement: "5",
        comment: "c",
      },
    ]);
    fake.respond(/information_schema\.COLUMNS/, [
      mysqlRow({
        name: "id",
        type: "int",
        dataType: "int",
        nullable: "NO",
        extra: "auto_increment",
      }),
      mysqlRow({ name: "note", defaultValue: "x", collation: "utf8mb4_bin", comment: "it's" }),
    ]);
    fake.respond(/information_schema\.STATISTICS/, [
      keyRow({ indexName: "PRIMARY", nonUnique: 0, column: "id" }),
      keyRow({ indexName: "idx_note", column: "note" }),
    ]);
    fake.respond(/CHECK_CONSTRAINTS/, [{ name: "chk", expression: "(`id` > 0)", level: null }]);
    const adapter = createMysqlSchemaAdapter(config, fake.factory, ctx);
    const design = await adapter.design("app", { schema: null, table: "t'; DROP" });
    expect(design.checks).toEqual([
      { name: "chk", expression: "(`id` > 0)", editable: true, reason: null },
    ]);
    expect(design.version).toMatch(/^[0-9a-f]{64}$/);
    const queries = fake.calls.filter((call) => /FROM information_schema/.test(call.text));
    expect(queries.length).toBeGreaterThan(0);
    for (const call of queries) {
      expect(call.text).not.toContain("DROP");
      expect(call.params).toContain("t'; DROP");
    }
    expect(diff(design, draftOf(design), { dialect: "mysql", userTypes: new Set() })).toEqual([]);
    await adapter.close();
  });

  test("MySQL 8 reads the live counter after dropping the statistics cache", async () => {
    const respond = (fake: FakeSqlFactory, version: string) => {
      fake.respond(/SELECT VERSION/, [{ version }]);
      fake.respond(/information_schema\.TABLES/, [
        { type: "BASE TABLE", engine: "InnoDB", collation: null, autoIncrement: "5", comment: "" },
      ]);
      fake.respond(/information_schema\.COLUMNS/, [mysqlRow({ name: "id" })]);
    };
    const mysql = new FakeSqlFactory();
    respond(mysql, "8.4.0");
    const mysqlAdapter = createMysqlSchemaAdapter(config, mysql.factory, ctx);
    await mysqlAdapter.design("app", { schema: null, table: "t" });
    const texts = mysql.calls.map((call) => call.text);
    const reset = texts.findIndex((text) => /information_schema_stats_expiry\s*=\s*0/.test(text));
    expect(reset).toBeGreaterThanOrEqual(0);
    expect(reset).toBeLessThan(texts.findIndex((text) => /information_schema\.TABLES/.test(text)));

    const mariadb = new FakeSqlFactory();
    respond(mariadb, "11.8.2-MariaDB");
    const mariaAdapter = createMysqlSchemaAdapter(
      { ...config, engine: "mariadb" },
      mariadb.factory,
      ctx,
    );
    await mariaAdapter.design("app", { schema: null, table: "t" });
    expect(mariadb.calls.some((call) => /stats_expiry/.test(call.text))).toBe(false);
  });

  test("MariaDB column-level checks lock their column and aren't table checks", async () => {
    const fake = new FakeSqlFactory();
    fake.respond(/SELECT VERSION/, [{ version: "11.8.2-MariaDB" }]);
    fake.respond(/information_schema\.TABLES/, [
      { type: "BASE TABLE", engine: "InnoDB", collation: null, autoIncrement: null, comment: "" },
    ]);
    fake.respond(/information_schema\.COLUMNS/, [
      mysqlRow({ name: "a", type: "int", dataType: "int" }),
      mysqlRow({ name: "b", type: "int", dataType: "int" }),
    ]);
    fake.respond(/CHECK_CONSTRAINTS/, [
      { name: "a", expression: "`a` > 0", level: "Column" },
      { name: "t_chk", expression: "`a` < `b`", level: "Table" },
    ]);
    const adapter = createMysqlSchemaAdapter({ ...config, engine: "mariadb" }, fake.factory, ctx);
    const design = await adapter.design("app", { schema: null, table: "t" });
    expect(design.checks.map((check) => check.name)).toEqual(["t_chk"]);
    const [a, b] = design.columns;
    expect(a).toMatchObject({
      editable: false,
      reason: "Has a column-level CHECK; edit it in the SQL editor",
    });
    expect(b?.editable).toBe(true);
    expect(fake.calls.some((call) => /LEVEL/.test(call.text))).toBe(true);
  });

  test("MySQL 8 unescapes quotes in CHECK_CLAUSE", async () => {
    const fake = new FakeSqlFactory();
    fake.respond(/SELECT VERSION/, [{ version: "8.4.0" }]);
    fake.respond(/information_schema\.TABLES/, [
      { type: "BASE TABLE", engine: "InnoDB", collation: null, autoIncrement: null, comment: "" },
    ]);
    fake.respond(/CHECK_CONSTRAINTS/, [
      { name: "c", expression: "(`s` <> _utf8mb4\\'x\\')", level: null },
    ]);
    const adapter = createMysqlSchemaAdapter(config, fake.factory, ctx);
    const design = await adapter.design("app", { schema: null, table: "t" });
    expect(design.checks[0]?.expression).toBe("(`s` <> _utf8mb4'x')");
  });
  test("a missing table is not_found and a view is unsupported", async () => {
    const fake = new FakeSqlFactory();
    const adapter = createMysqlSchemaAdapter(config, fake.factory, ctx);
    await expect(adapter.design("app", { schema: null, table: "x" })).rejects.toMatchObject({
      code: "not_found",
    });
    fake.respond(/information_schema\.TABLES/, [
      { type: "VIEW", engine: null, collation: null, autoIncrement: null, comment: "" },
    ]);
    await expect(adapter.design("app", { schema: null, table: "v" })).rejects.toBeInstanceOf(
      SchemaError,
    );
  });

  test("a Postgres design diffs to nothing against its own draft", async () => {
    const fake = new FakeSqlFactory();
    fake.respond(/FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace\s+WHERE/, [
      { kind: "r", comment: null },
    ]);
    fake.respond(/format_type/, [
      pgRow({
        name: "id",
        type: "integer",
        nullable: false,
        defaultSql: "nextval('t_id_seq'::regclass)",
      }),
      pgRow({ name: "note", defaultSql: "'x'::character varying" }),
    ]);
    fake.respond(/FROM pg_constraint con\s+JOIN pg_class c/, [
      { name: "t_pkey", type: "p", expression: null, ord: 1, column: "id", checkOddities: false },
    ]);
    const adapter = createPostgresSchemaAdapter(
      { ...config, engine: "postgres" },
      fake.factory,
      ctx,
    );
    const design = await adapter.design("app", { schema: null, table: "t" });
    expect(design.ref).toEqual({ schema: "public", table: "t" });
    expect(design.primaryKey).toEqual({ name: null, columns: ["id"] });
    expect(diff(design, draftOf(design), { dialect: "postgres", userTypes: new Set() })).toEqual(
      [],
    );
  });

  test("run reports applied and unrun statements, or nothing applied when atomic", async () => {
    const fake = new FakeSqlFactory();
    fake.respondExecute(/BAD/, driverError({ errno: 1064 }, "syntax error"));
    const adapter = createMysqlSchemaAdapter(config, fake.factory, ctx);
    const failure = await adapter.run("app", ["A", "BAD", "C"], false).catch((error) => error);
    expect(failure).toBeInstanceOf(SchemaError);
    expect(failure.code).toBe("ddl_failed");
    expect(failure.failure).toMatchObject({ statement: "BAD", applied: ["A"], notRun: ["C"] });
    const atomic = await adapter.run("app", ["A", "BAD", "C"], true).catch((error) => error);
    expect(atomic.failure).toMatchObject({ applied: [], notRun: ["A", "C"] });
    expect(fake.calls.map((call) => call.text)).toContain("ROLLBACK");
    expect(await adapter.run("app", ["A"], false)).toEqual({ applied: ["A"] });
  });

  test("a lost connection after earlier statements still reports what was applied", async () => {
    const fake = new FakeSqlFactory();
    fake.respondExecute(/BAD/, driverError({ code: "ECONNRESET" }, "socket closed"));
    const adapter = createMysqlSchemaAdapter(config, fake.factory, ctx);
    const failure = await adapter.run("app", ["A", "BAD", "C"], false).catch((error) => error);
    expect(failure).toBeInstanceOf(SchemaError);
    expect(failure.code).toBe("ddl_failed");
    expect(failure.failure).toMatchObject({ statement: "BAD", applied: ["A"], notRun: ["C"] });
    expect(failure.cause).toBeInstanceOf(TargetError);
    expect(failure.cause.code).toBe("unreachable");
    const first = await adapter.run("app", ["BAD"], false).catch((error) => error);
    expect(first).toBeInstanceOf(TargetError);
  });
});
