import { describe, expect, test } from "bun:test";
import type {
  ColumnDesign,
  SchemaFeatures,
  TableDesign,
  TableDraft,
  TableRef,
} from "@dpilot/shared";
import { diff } from "./design-diff.ts";
import type { LiteralMode } from "./literals.ts";
import { buildPostgres, createTableScript, type PostgresBuildContext } from "./postgres-ddl.ts";
import { SchemaError } from "./types.ts";

const features: SchemaFeatures = {
  columnPosition: false,
  checks: true,
  renameColumn: true,
  virtualGenerated: false,
  nullsNotDistinct: true,
  dropDatabaseForce: true,
};
const standard: LiteralMode = { dialect: "postgres", standardStrings: true };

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
    ref: { schema: "public", table: "orders" },
    comment: "",
    options: { engine: null, collation: null, autoIncrement: null },
    columns: [
      column("id", "integer", { nullable: false, autoIncrement: "identity_by_default" }),
      column("c", "text"),
      column("note", "text"),
    ],
    primaryKey: { name: "orders_pkey", columns: ["id"] },
    indexes: [],
    checks: [],
    foreignKeys: [],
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
  literal: LiteralMode = standard,
  incoming: PostgresBuildContext["incoming"] = [],
) {
  const userTypes = new Set<string>();
  const changes = diff(original, draft, { dialect: "postgres", userTypes });
  const ref: TableRef = draft.ref;
  return buildPostgres(changes, { ref, draft, original, literal, features, incoming, userTypes });
}

function edit(mutate: (draft: TableDraft) => void, design = fixture()) {
  const draft = draftOf(design);
  mutate(draft);
  return build(design, draft);
}

function column0(draft: TableDraft, name: string) {
  const found = draft.columns.find((c) => c.name === name);
  if (!found) throw new Error(`no column ${name}`);
  return found;
}

describe("postgres ddl builder", () => {
  test("an unchanged design yields no statements", () => {
    const design = fixture();
    expect(build(design, draftOf(design))).toEqual({
      statements: [],
      warnings: [],
      destructive: false,
      destructiveReasons: [],
    });
  });

  test("each attribute is its own ALTER COLUMN clause", () => {
    const preview = edit((draft) => {
      const c = column0(draft, "c");
      c.nullable = false;
      c.default = { kind: "literal", text: "it's" };
    });
    expect(preview.statements).toEqual([
      `ALTER TABLE "public"."orders" ALTER COLUMN "c" SET DEFAULT 'it''s'`,
      `ALTER TABLE "public"."orders" ALTER COLUMN "c" SET NOT NULL`,
    ]);
    expect(preview.destructive).toBe(true);
    expect(preview.destructiveReasons).toEqual([`Makes column "c" NOT NULL`]);
  });

  test("type change carries USING", () => {
    const preview = edit((draft) => {
      const c = column0(draft, "c");
      c.type = "integer";
      c.using = "c::integer";
    });
    expect(preview.statements).toEqual([
      `ALTER TABLE "public"."orders" ALTER COLUMN "c" TYPE integer USING c::integer`,
    ]);
    expect(preview.destructive).toBe(true);
    expect(preview.warnings).toEqual([]);
  });

  test("type change without USING warns", () => {
    const preview = edit((draft) => {
      column0(draft, "c").type = "integer";
    });
    expect(preview.statements).toEqual([
      `ALTER TABLE "public"."orders" ALTER COLUMN "c" TYPE integer`,
    ]);
    expect(preview.warnings[0]).toContain("USING");
  });

  test("widening a type is not destructive and needs no USING warning", () => {
    const design = fixture();
    design.columns[1] = column("c", "character varying(100)");
    const widened = edit((draft) => {
      column0(draft, "c").type = "varchar(200)";
    }, design);
    expect(widened.statements).toHaveLength(1);
    expect(widened.destructive).toBe(false);
    expect(widened.warnings).toEqual([]);
    const narrowed = edit((draft) => {
      column0(draft, "c").type = "varchar(50)";
    }, design);
    expect(narrowed.destructive).toBe(true);
  });

  test("comments use COMMENT ON with quoted literals", () => {
    const preview = edit((draft) => {
      draft.comment = "it's";
      column0(draft, "c").comment = "back\\slash";
    });
    expect(preview.statements).toEqual([
      `COMMENT ON COLUMN "public"."orders"."c" IS 'back\\slash'`,
      `COMMENT ON TABLE "public"."orders" IS 'it''s'`,
    ]);
  });

  test("clearing a comment uses NULL", () => {
    const design = fixture();
    design.columns[1] = column("c", "text", { comment: "x" });
    const preview = edit((draft) => {
      column0(draft, "c").comment = "";
    }, design);
    expect(preview.statements).toEqual([`COMMENT ON COLUMN "public"."orders"."c" IS NULL`]);
  });

  test("identity add and drop", () => {
    const added = edit((draft) => {
      column0(draft, "c").autoIncrement = "identity_always";
    });
    expect(added.statements).toEqual([
      `ALTER TABLE "public"."orders" ALTER COLUMN "c" ADD GENERATED ALWAYS AS IDENTITY`,
    ]);
    const dropped = edit((draft) => {
      column0(draft, "id").autoIncrement = "none";
    });
    expect(dropped.statements).toEqual([
      `ALTER TABLE "public"."orders" ALTER COLUMN "id" DROP IDENTITY`,
    ]);
    expect(dropped.destructive).toBe(true);
  });

  test("new auto-increment column is GENERATED BY DEFAULT AS IDENTITY", () => {
    const preview = edit((draft) => {
      draft.columns.push({
        ...column("seq", "bigint", { nullable: false, autoIncrement: "auto_increment" }),
        originalName: null,
        using: null,
        after: null,
      });
    });
    expect(preview.statements).toEqual([
      `ALTER TABLE "public"."orders" ADD COLUMN "seq" bigint GENERATED BY DEFAULT AS IDENTITY NOT NULL`,
    ]);
  });

  test("sequence default round-trips without statements", () => {
    const design = fixture();
    design.columns[0] = column("id", "integer", {
      nullable: false,
      autoIncrement: "sequence",
      default: { kind: "expression", sql: "nextval('orders_id_seq'::regclass)" },
    });
    expect(build(design, draftOf(design)).statements).toEqual([]);
  });

  test("warns that column position is ignored", () => {
    const preview = edit((draft) => {
      draft.columns.push({
        ...column("z", "text"),
        originalName: null,
        using: null,
        after: "first",
      });
    });
    expect(preview.warnings).toEqual(["Postgres can't reorder columns; the position is ignored."]);
  });

  test("fulltext index is GIN on to_tsvector('english', â€¦) with the config as a literal", () => {
    const preview = edit((draft) => {
      draft.indexes.push({
        name: "ft",
        unique: false,
        method: "fulltext",
        parts: [{ column: "note", direction: "asc", length: null }],
        predicate: null,
        fulltextConfig: "english",
        originalName: null,
      });
    });
    expect(preview.statements).toEqual([
      `CREATE INDEX "ft" ON "public"."orders" USING gin ((to_tsvector('english', "note")))`,
    ]);
  });

  test("table rename is last", () => {
    const preview = edit((draft) => {
      draft.ref = { schema: "public", table: "sales" };
      draft.comment = "new";
      column0(draft, "c").nullable = false;
    });
    expect(preview.statements.at(-1)).toBe(`ALTER TABLE "public"."orders" RENAME TO "sales"`);
    expect(preview.statements).toHaveLength(3);
  });

  test("drops come first and mark destructive", () => {
    const design = fixture();
    design.checks = [{ name: "chk", expression: "id > 0", editable: true, reason: null }];
    const preview = edit((draft) => {
      draft.checks = [];
      draft.columns = draft.columns.filter((c) => c.name !== "note");
    }, design);
    expect(preview.statements).toEqual([
      `ALTER TABLE "public"."orders" DROP CONSTRAINT "chk"`,
      `ALTER TABLE "public"."orders" DROP COLUMN "note"`,
    ]);
    expect(preview.destructiveReasons).toEqual([`Drops check "chk"`, `Drops column "note"`]);
  });

  test("a primary key change drops the old key early and adds the new one after new columns", () => {
    const preview = edit((draft) => {
      draft.columns.push({ ...column0(draft, "id"), name: "tenant", originalName: null });
      draft.primaryKey = { name: "orders_pkey", columns: ["id", "tenant"] };
    });
    const dropAt = preview.statements.findIndex((s) => s.includes(`DROP CONSTRAINT "orders_pkey"`));
    const addColAt = preview.statements.findIndex((s) => s.includes(`ADD COLUMN "tenant"`));
    const addPkAt = preview.statements.findIndex((s) =>
      s.includes(`ADD CONSTRAINT "orders_pkey" PRIMARY KEY ("id", "tenant")`),
    );
    expect(dropAt).toBeGreaterThanOrEqual(0);
    expect(addColAt).toBeGreaterThan(dropAt);
    expect(addPkAt).toBeGreaterThan(addColAt);
  });

  test("warns about incoming foreign keys on a dropped column", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.primaryKey = null;
    draft.columns = draft.columns.filter((c) => c.name !== "id");
    const incoming = [
      { name: "f", fromSchema: null, fromTable: "t", columns: ["o"], refColumns: ["id"] },
    ];
    const preview = build(design, draft, standard, incoming);
    expect(preview.warnings).toContain(`1 foreign key in other tables reference column "id".`);
  });

  test("createTableScript emits table, indexes, comments", () => {
    const design = fixture();
    design.comment = "Orders";
    design.columns[1] = column("c", "character varying(10)", { comment: "free" });
    design.indexes = [
      {
        name: "idx_c",
        unique: true,
        method: "btree",
        parts: [{ column: "c", direction: "desc", length: null }],
        predicate: "c is not null",
        fulltextConfig: null,
        editable: true,
        reason: null,
      },
    ];
    design.foreignKeys = [
      {
        name: "fk",
        columns: ["id"],
        refSchema: "public",
        refTable: "users",
        refColumns: ["id"],
        onDelete: "cascade",
        onUpdate: "no_action",
        editable: true,
        reason: null,
      },
    ];
    expect(createTableScript(design)).toBe(
      [
        `CREATE TABLE "public"."orders" (`,
        `  "id" integer GENERATED BY DEFAULT AS IDENTITY NOT NULL,`,
        `  "c" character varying(10),`,
        `  "note" text,`,
        `  CONSTRAINT "orders_pkey" PRIMARY KEY ("id"),`,
        `  CONSTRAINT "fk" FOREIGN KEY ("id") REFERENCES "public"."users" ("id") ` +
          "ON DELETE CASCADE ON UPDATE NO ACTION",
        ");",
        "",
        `CREATE UNIQUE INDEX "idx_c" ON "public"."orders" USING btree ("c" DESC) WHERE c is not null;`,
        "",
        `COMMENT ON TABLE "public"."orders" IS 'Orders';`,
        "",
        `COMMENT ON COLUMN "public"."orders"."c" IS 'free';`,
        "",
      ].join("\n"),
    );
  });
});

describe("postgres ddl quoting", () => {
  const hostile = `a"b'c\\d\ne$$ --`;

  test("hostile identifiers are quoted everywhere", () => {
    const design = fixture();
    const draft = draftOf(design);
    draft.ref = { schema: hostile, table: hostile };
    draft.originalRef = null;
    draft.columns = [
      {
        ...column(hostile, "text", { comment: hostile }),
        originalName: null,
        using: null,
        after: null,
      },
    ];
    draft.primaryKey = { name: hostile, columns: [hostile] };
    draft.indexes = [
      {
        name: hostile,
        unique: false,
        method: "btree",
        parts: [{ column: hostile, direction: "asc", length: null }],
        predicate: null,
        fulltextConfig: null,
        originalName: null,
      },
    ];
    draft.checks = [];
    draft.foreignKeys = [];
    draft.comment = hostile;
    const quoted = `"a""b'c\\d\ne$$ --"`;
    const text = build(null, draft).statements.join("\n;\n");
    expect(text).toContain(`CREATE TABLE ${quoted}.${quoted} (\n  ${quoted} text`);
    expect(text).toContain(`CONSTRAINT ${quoted} PRIMARY KEY (${quoted})`);
    expect(text).toContain(`CREATE INDEX ${quoted} ON ${quoted}.${quoted} USING btree (${quoted})`);
    expect(text).toContain(`COMMENT ON TABLE ${quoted}.${quoted} IS 'a"b''c\\d\ne$$ --'`);
    expect(text).toContain(`COMMENT ON COLUMN ${quoted}.${quoted}.${quoted} IS 'a"b''c\\d`);
  });

  test("hostile defaults and comments are literals, with the escape-string mode honored", () => {
    const apply = (literal: LiteralMode) => {
      const design = fixture();
      const draft = draftOf(design);
      column0(draft, "c").default = { kind: "literal", text: hostile };
      return build(design, draft, literal).statements;
    };
    expect(apply(standard)).toEqual([
      `ALTER TABLE "public"."orders" ALTER COLUMN "c" SET DEFAULT 'a"b''c\\d\ne$$ --'`,
    ]);
    expect(apply({ dialect: "postgres", standardStrings: false })).toEqual([
      `ALTER TABLE "public"."orders" ALTER COLUMN "c" SET DEFAULT E'a"b''c\\\\d\ne$$ --'`,
    ]);
  });

  test("NUL in names and literals is rejected", () => {
    const rejects = (run: () => unknown) => {
      try {
        run();
      } catch (error) {
        expect(error).toBeInstanceOf(SchemaError);
        expect((error as SchemaError).code).toBe("invalid_request");
        return;
      }
      throw new Error("expected a SchemaError");
    };
    rejects(() =>
      edit((draft) => {
        column0(draft, "c").comment = "a\0b";
      }),
    );
    rejects(() =>
      edit((draft) => {
        column0(draft, "c").default = { kind: "literal", text: "\0" };
      }),
    );
    rejects(() =>
      edit((draft) => {
        column0(draft, "c").name = "x\0y";
      }),
    );
  });

  test("a type that parseType rejects never reaches the statement", () => {
    const rejects = () =>
      edit((draft) => {
        column0(draft, "c").type = `text); DROP TABLE orders; --`;
      });
    expect(rejects).toThrow(SchemaError);
  });

  test("a user type named enum cannot smuggle quoted text into the type", () => {
    const design = fixture();
    const draft = draftOf(design);
    column0(draft, "c").type = String.raw`enum('a\', '; DROP TABLE users; --')`;
    const userTypes = new Set(["enum"]);
    const run = () =>
      buildPostgres(diff(design, draft, { dialect: "postgres", userTypes }), {
        ref: draft.ref,
        draft,
        original: design,
        literal: standard,
        features,
        incoming: [],
        userTypes,
      });
    expect(run).toThrow(SchemaError);
  });

  test("changing a column type drops and restores its default around TYPE", () => {
    const design = fixture();
    design.columns[1] = column("c", "text", { default: { kind: "literal", text: "active" } });
    const draft = draftOf(design);
    const c = column0(draft, "c");
    c.type = "integer";
    c.using = "status::integer";
    c.default = { kind: "literal", text: "0" };
    expect(build(design, draft).statements).toEqual([
      `ALTER TABLE "public"."orders" ALTER COLUMN "c" DROP DEFAULT`,
      `ALTER TABLE "public"."orders" ALTER COLUMN "c" TYPE integer USING status::integer`,
      `ALTER TABLE "public"."orders" ALTER COLUMN "c" SET DEFAULT '0'`,
    ]);
  });

  test("a type change with an unchanged default re-sets it after TYPE", () => {
    const design = fixture();
    design.columns[1] = column("c", "text", { default: { kind: "literal", text: "5" } });
    const draft = draftOf(design);
    column0(draft, "c").type = "varchar(10)";
    expect(build(design, draft).statements).toEqual([
      `ALTER TABLE "public"."orders" ALTER COLUMN "c" DROP DEFAULT`,
      `ALTER TABLE "public"."orders" ALTER COLUMN "c" TYPE varchar(10)`,
      `ALTER TABLE "public"."orders" ALTER COLUMN "c" SET DEFAULT '5'`,
    ]);
  });
});
