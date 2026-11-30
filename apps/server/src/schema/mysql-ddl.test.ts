import { describe, expect, test } from "bun:test";
import type {
  ColumnDesign,
  DraftColumn,
  IncomingForeignKey,
  SchemaFeatures,
  TableDesign,
  TableDraft,
} from "@dpilot/shared";
import { type Change, diff } from "./design-diff.ts";
import type { LiteralMode } from "./literals.ts";
import { buildMysql, columnDefinition, type MysqlDdlContext } from "./mysql-ddl.ts";
import { SchemaError } from "./types.ts";

const escapes: LiteralMode = { dialect: "mysql", backslashEscapes: true };
const plain: LiteralMode = { dialect: "mysql", backslashEscapes: false };
const features: SchemaFeatures = {
  columnPosition: true,
  checks: true,
  renameColumn: true,
  virtualGenerated: true,
  nullsNotDistinct: false,
  dropDatabaseForce: false,
};

function column(name: string, type: string, extra: Partial<ColumnDesign> = {}): ColumnDesign {
  return {
    name,
    type,
    nullable: true,
    default: { kind: "none" },
    comment: "",
    collation: null,
    generated: null,
    autoIncrement: "none",
    onUpdate: null,
    invisible: false,
    editable: true,
    reason: null,
    ...extra,
  };
}

function fixture(): TableDesign {
  return {
    ref: { schema: null, table: "t" },
    comment: "",
    options: { engine: null, collation: null, autoIncrement: null },
    columns: [
      column("id", "bigint", { nullable: false, autoIncrement: "auto_increment" }),
      column("user_id", "int", { nullable: false }),
      column("c", "datetime(3)", {
        nullable: false,
        default: { kind: "expression", sql: "CURRENT_TIMESTAMP(3)" },
        comment: "it's",
        collation: "utf8mb4_bin",
        onUpdate: "CURRENT_TIMESTAMP(3)",
        invisible: true,
      }),
    ],
    primaryKey: { name: null, columns: ["id"] },
    indexes: [
      {
        name: "idx_user",
        unique: false,
        method: "btree",
        parts: [{ column: "user_id", direction: "asc", length: null }],
        predicate: null,
        fulltextConfig: null,
        editable: true,
        reason: null,
      },
    ],
    checks: [{ name: "chk_id", expression: "id > 0", editable: true, reason: null }],
    foreignKeys: [
      {
        name: "fk_user",
        columns: ["user_id"],
        refSchema: null,
        refTable: "users",
        refColumns: ["id"],
        onDelete: "cascade",
        onUpdate: "no_action",
        editable: true,
        reason: null,
      },
    ],
    incomingForeignKeys: [],
    triggers: [],
    version: "v1",
  };
}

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

function build(
  original: TableDesign | null,
  draft: TableDraft,
  extra: Partial<MysqlDdlContext> = {},
) {
  const changes: Change[] = diff(original, draft, { dialect: "mysql", userTypes: new Set() });
  return buildMysql(changes, {
    ref: original?.ref ?? draft.ref,
    draft,
    original,
    literal: escapes,
    features,
    incoming: [],
    flavor: "mysql",
    ...extra,
  });
}

function newColumn(name: string, extra: Partial<DraftColumn> = {}): DraftColumn {
  const { editable: _e, reason: _r, ...rest } = column(name, "int");
  return { ...rest, originalName: null, using: null, after: null, ...extra };
}

describe("mysql ddl", () => {
  test("generated columns state nullability on MySQL but not on MariaDB", () => {
    const col = newColumn("g", {
      generated: { kind: "stored", expression: "a + 1" },
      nullable: true,
    });
    expect(columnDefinition(col, escapes, "mysql")).toBe(
      "int GENERATED ALWAYS AS (a + 1) STORED NULL",
    );
    expect(columnDefinition(col, escapes, "mariadb")).toBe(
      "int GENERATED ALWAYS AS (a + 1) STORED",
    );
  });
  test("an unchanged design builds nothing", () => {
    const design = fixture();
    expect(build(design, draftOf(design)).statements).toEqual([]);
  });

  test("restates every attribute in MODIFY", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.columns[2] = { ...draft.columns[2]!, default: { kind: "none" }, nullable: false };
    const preview = build(design, draft);
    expect(preview.statements).toEqual([
      "ALTER TABLE `t` MODIFY COLUMN `c` datetime(3) COLLATE utf8mb4_bin NOT NULL " +
        "ON UPDATE CURRENT_TIMESTAMP(3) INVISIBLE COMMENT 'it''s'",
    ]);
    draft.columns[2] = {
      ...draft.columns[2]!,
      default: { kind: "expression", sql: "CURRENT_TIMESTAMP(3)" },
      comment: "it's!",
    };
    expect(build(design, draft).statements).toEqual([
      "ALTER TABLE `t` MODIFY COLUMN `c` datetime(3) COLLATE utf8mb4_bin NOT NULL " +
        "DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3) INVISIBLE COMMENT 'it''s!'",
    ]);
  });

  test("renames with CHANGE when other attributes change, RENAME COLUMN otherwise", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.columns[1] = { ...draft.columns[1]!, name: "owner" };
    draft.foreignKeys[0] = { ...draft.foreignKeys[0]!, columns: ["owner"] };
    draft.indexes[0] = {
      ...draft.indexes[0]!,
      parts: [{ column: "owner", direction: "asc", length: null }],
    };
    expect(build(design, draft).statements).toEqual([
      "ALTER TABLE `t` RENAME COLUMN `user_id` TO `owner`",
    ]);
    const old = { ...features, renameColumn: false };
    expect(build(design, draft, { features: old }).statements).toEqual([
      "ALTER TABLE `t` CHANGE COLUMN `user_id` `owner` int NOT NULL",
    ]);
    draft.columns[1] = { ...draft.columns[1]!, type: "bigint" };
    expect(build(design, draft).statements).toEqual([
      "ALTER TABLE `t` CHANGE COLUMN `user_id` `owner` bigint NOT NULL",
    ]);
  });

  test("splits FK drop, main alter and FK add into three statements", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.foreignKeys[0] = { ...draft.foreignKeys[0]!, onDelete: "set_null" };
    draft.comment = "x";
    expect(build(design, draft).statements).toEqual([
      "ALTER TABLE `t` DROP FOREIGN KEY `fk_user`",
      "ALTER TABLE `t` COMMENT = 'x'",
      "ALTER TABLE `t` ADD CONSTRAINT `fk_user` FOREIGN KEY (`user_id`) " +
        "REFERENCES `users` (`id`) ON DELETE SET NULL",
    ]);
  });

  test("redefining an index that backs a foreign key drops and adds it in one ALTER", () => {
    const design = fixture();
    design.columns.push(column("a", "int"), column("b", "int"));
    design.indexes = [
      {
        name: "idx_a",
        unique: false,
        method: "btree",
        parts: [{ column: "a", direction: "asc", length: null }],
        predicate: null,
        fulltextConfig: null,
        editable: true,
        reason: null,
      },
    ];
    design.foreignKeys = [{ ...design.foreignKeys[0]!, name: "fk_a", columns: ["a"] }];
    const draft = draftOf(design);
    draft.indexes[0] = {
      ...draft.indexes[0]!,
      parts: [
        { column: "a", direction: "asc", length: null },
        { column: "b", direction: "asc", length: null },
      ],
    };
    const { statements } = build(design, draft);
    expect(statements.some((s) => s === "ALTER TABLE `t` DROP INDEX `idx_a`")).toBe(false);
    expect(statements).toHaveLength(1);
    const [main] = statements;
    expect(main).toContain("DROP INDEX `idx_a`");
    expect(main?.indexOf("DROP INDEX `idx_a`")).toBeLessThan(
      main?.indexOf("ADD INDEX `idx_a`") ?? 0,
    );
  });

  test("drops a check with DROP CHECK on MySQL and DROP CONSTRAINT on MariaDB", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.checks = [];
    expect(build(design, draft, { flavor: "mysql" }).statements).toEqual([
      "ALTER TABLE `t` DROP CHECK `chk_id`",
    ]);
    expect(build(design, draft, { flavor: "mariadb" }).statements).toEqual([
      "ALTER TABLE `t` DROP CONSTRAINT `chk_id`",
    ]);
  });

  test("renaming the table is the last statement and uses the old name before it", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.ref = { schema: null, table: "t2" };
    draft.foreignKeys[0] = { ...draft.foreignKeys[0]!, onDelete: "restrict" };
    expect(build(design, draft).statements).toEqual([
      "ALTER TABLE `t` DROP FOREIGN KEY `fk_user`",
      "ALTER TABLE `t` ADD CONSTRAINT `fk_user` FOREIGN KEY (`user_id`) " +
        "REFERENCES `users` (`id`) ON DELETE RESTRICT",
      "ALTER TABLE `t` RENAME TO `t2`",
    ]);
  });

  test("create table puts keys, checks and FKs inline", () => {
    const design = fixture();
    const draft = draftOf(design);
    const create: TableDraft = {
      ...draft,
      originalRef: null,
      options: { engine: "InnoDB", collation: "utf8mb4_bin", autoIncrement: null },
      comment: "Orders",
      columns: draft.columns.map((c) => ({ ...c, originalName: null })),
      indexes: draft.indexes.map((i) => ({ ...i, originalName: null })),
      checks: draft.checks.map((c) => ({ ...c, originalName: null })),
      foreignKeys: draft.foreignKeys.map((f) => ({ ...f, originalName: null })),
    };
    const [statement] = build(null, create).statements;
    expect(statement).toBe(
      [
        "CREATE TABLE `t` (",
        "  `id` bigint NOT NULL AUTO_INCREMENT,",
        "  `user_id` int NOT NULL,",
        "  `c` datetime(3) COLLATE utf8mb4_bin NOT NULL DEFAULT CURRENT_TIMESTAMP(3) " +
          "ON UPDATE CURRENT_TIMESTAMP(3) INVISIBLE COMMENT 'it''s',",
        "  PRIMARY KEY (`id`),",
        "  INDEX `idx_user` (`user_id`),",
        "  CONSTRAINT `chk_id` CHECK (id > 0),",
        "  CONSTRAINT `fk_user` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`) ON DELETE CASCADE",
        ") ENGINE = InnoDB COLLATE = utf8mb4_bin COMMENT = 'Orders'",
      ].join("\n"),
    );
  });

  test("marks drop column, type change and NOT NULL as destructive, with reasons", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.columns = draft.columns.filter((c) => c.name !== "c");
    draft.columns[1] = { ...draft.columns[1]!, type: "smallint" };
    const preview = build(design, draft);
    expect(preview.destructive).toBe(true);
    expect(preview.destructiveReasons).toHaveLength(2);

    const nullable = fixture();
    nullable.columns[1] = column("user_id", "int", { nullable: true });
    const notNull = draftOf(nullable);
    notNull.columns[1] = { ...notNull.columns[1]!, nullable: false };
    notNull.foreignKeys = [];
    notNull.indexes = [];
    nullable.foreignKeys = [];
    nullable.indexes = [];
    const result = build(nullable, notNull);
    expect(result.destructive).toBe(true);
    expect(result.destructiveReasons[0]).toContain("NOT NULL");
    expect(build(design, { ...draftOf(design), comment: "x" }).destructive).toBe(false);
  });

  test("widening a type is not destructive, narrowing is", () => {
    const design = fixture();
    design.columns[1] = column("user_id", "varchar(100)", { nullable: false });
    design.foreignKeys = [];
    design.indexes = [];
    const retype = (type: string) => {
      const draft = draftOf(design);
      draft.columns[1] = { ...draft.columns[1]!, type };
      return build(design, draft);
    };
    const widened = retype("varchar(200)");
    expect(widened.statements).toHaveLength(1);
    expect(widened.destructive).toBe(false);
    expect(retype("varchar(50)").destructive).toBe(true);
  });

  test("warns about incoming FKs on a dropped column", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.columns = draft.columns.filter((c) => c.name !== "c");
    const incoming: IncomingForeignKey[] = [
      { name: "f", fromSchema: null, fromTable: "o", columns: ["t_id"], refColumns: ["c"] },
    ];
    const preview = build(design, draft, { incoming });
    expect(preview.warnings).toEqual(['1 foreign key in another table references column "c".']);
  });

  test("puts position with FIRST/AFTER", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.columns.push(newColumn("a", { after: "first" }), newColumn("b", { after: "id" }));
    expect(build(design, draft).statements).toEqual([
      "ALTER TABLE `t` ADD COLUMN `a` int NULL FIRST, ADD COLUMN `b` int NULL AFTER `id`",
    ]);
  });

  test("fulltext index uses ADD FULLTEXT INDEX", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.columns.push(newColumn("body"));
    draft.indexes.push({
      name: "ft",
      unique: false,
      method: "fulltext",
      parts: [{ column: "body", direction: "asc", length: null }],
      predicate: null,
      fulltextConfig: null,
      originalName: null,
    });
    expect(build(design, draft).statements).toEqual([
      "ALTER TABLE `t` ADD COLUMN `body` int NULL, ADD FULLTEXT INDEX `ft` (`body`)",
    ]);
  });

  test("binary literal default uses X''", () => {
    const text = columnDefinition(
      newColumn("b", { type: "varbinary(4)", default: { kind: "literal", text: "ab" } }),
      escapes,
      "mysql",
    );
    expect(text).toBe("varbinary(4) NULL DEFAULT X'6162'");
  });

  test("non-timestamp expression defaults are parenthesised", () => {
    const text = columnDefinition(
      newColumn("u", { type: "varchar(36)", default: { kind: "expression", sql: "uuid()" } }),
      escapes,
      "mysql",
    );
    expect(text).toBe("varchar(36) NULL DEFAULT (uuid())");
  });
});

describe("mysql ddl quoting", () => {
  const hostile = "a`b'c\"d\\e\nf";

  test("identifiers double backticks everywhere", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.ref = { schema: "s`x", table: "t`y" };
    const create: TableDraft = {
      ...draft,
      originalRef: null,
      columns: [{ ...newColumn(hostile), type: "int" }],
      primaryKey: { name: null, columns: [hostile] },
      indexes: [],
      checks: [],
      foreignKeys: [
        {
          name: hostile,
          columns: [hostile],
          refSchema: "r`s",
          refTable: "r`t",
          refColumns: [hostile],
          onDelete: "no_action",
          onUpdate: "no_action",
          originalName: null,
        },
      ],
    };
    const [statement] = build(null, create).statements;
    const quoted = "`a``b'c\"d\\e\nf`";
    expect(statement).toContain("CREATE TABLE `s``x`.`t``y` (");
    expect(statement).toContain(`${quoted} int NULL`);
    expect(statement).toContain(`PRIMARY KEY (${quoted})`);
    expect(statement).toContain(
      `CONSTRAINT ${quoted} FOREIGN KEY (${quoted}) REFERENCES \`r\`\`s\`.\`r\`\`t\` (${quoted})`,
    );
  });

  test("comments and literal defaults are quoted in both sql modes", () => {
    const col = newColumn("c", {
      type: "varchar(9)",
      comment: hostile,
      default: { kind: "literal", text: hostile },
    });
    expect(columnDefinition(col, escapes, "mysql")).toBe(
      "varchar(9) NULL DEFAULT 'a`b''c\"d\\\\e\nf' COMMENT 'a`b''c\"d\\\\e\nf'",
    );
    expect(columnDefinition(col, plain, "mysql")).toBe(
      "varchar(9) NULL DEFAULT 'a`b''c\"d\\e\nf' COMMENT 'a`b''c\"d\\e\nf'",
    );
    const trailing = newColumn("c", { comment: "x\\" });
    expect(columnDefinition(trailing, escapes, "mysql")).toBe("int NULL COMMENT 'x\\\\'");
  });

  test("NUL is escaped under backslash escapes and refused otherwise", () => {
    const col = newColumn("c", { comment: "a\0b" });
    expect(columnDefinition(col, escapes, "mysql")).toBe("int NULL COMMENT 'a\\0b'");
    expect(() => columnDefinition(col, plain, "mysql")).toThrow(SchemaError);
    const nulName = fixture();
    const draft = draftOf(nulName);
    draft.columns.push(newColumn("a\0b"));
    expect(() => build(nulName, draft)).toThrow(SchemaError);
  });

  test("types come only from the canonical form, and quote-breaking enums are refused", () => {
    const enumCol = newColumn("e", { type: "ENUM( 'a' , 'b''c' )" });
    expect(columnDefinition(enumCol, escapes, "mysql")).toBe("enum('a','b''c') NULL");
    const breaking = newColumn("e", { type: "enum('a\\')" });
    expect(() => columnDefinition(breaking, escapes, "mysql")).toThrow(SchemaError);
    expect(() =>
      columnDefinition(newColumn("x", { type: "int; DROP TABLE t" }), escapes, "mysql"),
    ).toThrow(SchemaError);
  });

  test("collation, engine, ON UPDATE and auto-increment value reject non-words", () => {
    const bad = newColumn("c", { collation: "x; DROP TABLE t" });
    expect(() => columnDefinition(bad, escapes, "mysql")).toThrow(SchemaError);
    const onUpdate = newColumn("c", { onUpdate: "1; DROP TABLE t" });
    expect(() => columnDefinition(onUpdate, escapes, "mysql")).toThrow(SchemaError);
    const design = fixture();
    const draft = draftOf(design);
    draft.options = { ...draft.options, engine: "InnoDB`; DROP" };
    expect(() => build(design, draft)).toThrow(SchemaError);
    draft.options = { ...draft.options, engine: null, autoIncrement: "1; DROP" };
    expect(() => build(design, draft)).toThrow(SchemaError);
  });

  test("table comment with hostile text is quoted", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.comment = hostile;
    expect(build(design, draft).statements).toEqual([
      "ALTER TABLE `t` COMMENT = 'a`b''c\"d\\\\e\nf'",
    ]);
  });
});
