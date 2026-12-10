import { describe, expect, test } from "bun:test";
import type { TriggerDesign, TriggerInput, TriggerOpRequest } from "@dpilot/shared";
import { buildTrigger, managedFunctionName, type TriggerContext } from "./triggers.ts";

const mysqlRef = { schema: null, table: "orders" };
const pgRef = { schema: "shop", table: "orders" };

const input = (extra: Partial<TriggerInput> = {}): TriggerInput => ({
  name: "audit",
  timing: "after",
  events: ["insert"],
  level: "row",
  when: null,
  body: "SET @n = 1",
  ...extra,
});

const request = (extra: Partial<TriggerOpRequest> = {}): TriggerOpRequest => ({
  ref: mysqlRef,
  op: "create",
  trigger: input(),
  originalName: null,
  version: null,
  ...extra,
});

const existing = (extra: Partial<TriggerDesign> = {}): TriggerDesign => ({
  ...input(),
  functionName: null,
  managed: false,
  editable: true,
  reason: null,
  version: "v1",
  ...extra,
});

const mysqlCtx = (triggers: TriggerDesign[] = []): TriggerContext => ({
  ref: mysqlRef,
  triggers,
  functionInUse: false,
  takenFunctions: new Set(),
});
const pgCtx = (
  triggers: TriggerDesign[] = [],
  functionInUse = false,
  takenFunctions: string[] = [],
): TriggerContext => ({
  ref: pgRef,
  triggers,
  functionInUse,
  takenFunctions: new Set(takenFunctions),
});

const fn = managedFunctionName("shop", "orders", "audit");
const managed = (extra: Partial<TriggerDesign> = {}) =>
  existing({ functionName: fn, managed: true, body: "BEGIN RETURN NEW; END", ...extra });
const pgInput = (extra: Partial<TriggerInput> = {}) =>
  input({ body: "BEGIN RETURN NEW; END", ...extra });

const code = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return (error as { code: string }).code;
  }
  return "none";
};

describe("MySQL", () => {
  test("create sends BEGIN … END as one statement", () => {
    const body = "BEGIN\n  SET @a = 1;\n  SET @b = 2;\nEND";
    const preview = buildTrigger(
      "mysql",
      request({ trigger: input({ timing: "before", events: ["update"], body: `${body};` }) }),
      mysqlCtx(),
    );
    expect(preview.statements).toEqual([
      `CREATE TRIGGER \`audit\` BEFORE UPDATE ON \`orders\` FOR EACH ROW ${body}`,
    ]);
    expect(preview.destructive).toBe(false);
  });

  test("replace is drop then create, and destructive", () => {
    const preview = buildTrigger(
      "mysql",
      request({ op: "replace", originalName: "audit", version: "v1" }),
      mysqlCtx([existing()]),
    );
    expect(preview.statements).toEqual([
      "DROP TRIGGER `audit`",
      "CREATE TRIGGER `audit` AFTER INSERT ON `orders` FOR EACH ROW SET @n = 1",
    ]);
    expect(preview.destructive).toBe(true);
    expect(preview.warnings).toHaveLength(1);
  });

  test("drop is destructive and never names another database", () => {
    const preview = buildTrigger(
      "mysql",
      request({ op: "drop", originalName: "audit", version: "v1" }),
      mysqlCtx([existing()]),
    );
    expect(preview).toMatchObject({ statements: ["DROP TRIGGER `audit`"], destructive: true });
  });

  test("quotes names so a name can't escape its identifier", () => {
    const name = "x` BEFORE INSERT ON `other`.`t` FOR EACH ROW SELECT 1 -- ";
    const [statement] = buildTrigger(
      "mysql",
      request({ trigger: input({ name }) }),
      mysqlCtx(),
    ).statements;
    expect(statement?.startsWith("CREATE TRIGGER `x`` BEFORE INSERT ON ``other``.``t``")).toBe(
      true,
    );
  });

  test("rejects multiple events, statement level, WHEN and INSTEAD OF", () => {
    const attempt = (extra: Partial<TriggerInput>) =>
      code(() => buildTrigger("mysql", request({ trigger: input(extra) }), mysqlCtx()));
    expect(attempt({ events: ["insert", "update"] })).toBe("invalid_request");
    expect(attempt({ events: ["truncate"] })).toBe("invalid_request");
    expect(attempt({ level: "statement" })).toBe("invalid_request");
    expect(attempt({ when: "1 = 1" })).toBe("invalid_request");
    expect(attempt({ timing: "instead_of" })).toBe("invalid_request");
    expect(attempt({ body: "  ;" })).toBe("invalid_request");
    expect(attempt({ name: "x".repeat(65) })).toBe("invalid_request");
  });
});

describe("Postgres", () => {
  test("managedFunctionName is dpilot_trg_ plus 8 hex characters of the SHA-256", () => {
    expect(fn).toMatch(/^dpilot_trg_[0-9a-f]{8}$/);
    expect(managedFunctionName("a", "b", "c")).not.toBe(managedFunctionName("a", "b", "d"));
  });

  test("create emits function (with COMMENT 'dpilot:trigger') then trigger", () => {
    const preview = buildTrigger(
      "postgres",
      request({
        ref: pgRef,
        trigger: pgInput({ timing: "before", events: ["insert", "update"], when: "NEW.id > 0" }),
      }),
      pgCtx(),
    );
    expect(preview.statements).toEqual([
      `CREATE FUNCTION "shop"."${fn}"() RETURNS trigger LANGUAGE plpgsql ` +
        "AS $dpilot_body$BEGIN RETURN NEW; END$dpilot_body$",
      `COMMENT ON FUNCTION "shop"."${fn}"() IS 'dpilot:trigger'`,
      'CREATE TRIGGER "audit" BEFORE INSERT OR UPDATE ON "shop"."orders" ' +
        `FOR EACH ROW WHEN (NEW.id > 0) EXECUTE FUNCTION "shop"."${fn}"()`,
    ]);
    expect(preview.destructive).toBe(false);
  });

  test("the dollar-quote tag never appears in the body", () => {
    const body = "BEGIN PERFORM '$dpilot_body$'; END";
    const [statement] = buildTrigger(
      "postgres",
      request({ ref: pgRef, trigger: pgInput({ body }) }),
      pgCtx(),
    ).statements;
    expect(statement).toContain(`AS $dpilot_body_1$${body}$dpilot_body_1$`);
  });

  test("replace keeps the function name and replaces it in place", () => {
    const preview = buildTrigger(
      "postgres",
      request({
        ref: pgRef,
        op: "replace",
        originalName: "audit",
        version: "v1",
        trigger: pgInput({ body: "BEGIN RETURN OLD; END" }),
      }),
      pgCtx([managed()]),
    );
    expect(preview.destructive).toBe(true);
    expect(preview.statements.map((s) => s.split('"')[0])).toEqual([
      "DROP TRIGGER ",
      "CREATE OR REPLACE FUNCTION ",
      "COMMENT ON FUNCTION ",
      "CREATE TRIGGER ",
    ]);
    expect(preview.statements[0]).toBe('DROP TRIGGER "audit" ON "shop"."orders"');
  });

  test("renaming through replace drops the old function and creates a new one", () => {
    const preview = buildTrigger(
      "postgres",
      request({
        ref: pgRef,
        op: "replace",
        originalName: "audit",
        version: "v1",
        trigger: pgInput({ name: "audit2" }),
      }),
      pgCtx([managed()]),
    );
    const next = managedFunctionName("shop", "orders", "audit2");
    expect(preview.statements).toContain(`DROP FUNCTION "shop"."${fn}"()`);
    expect(preview.statements.join("\n")).toContain(`CREATE FUNCTION "shop"."${next}"()`);
  });

  test("drop drops the managed function only when no other trigger uses it", () => {
    const drop = (functionInUse: boolean) =>
      buildTrigger(
        "postgres",
        request({ ref: pgRef, op: "drop", originalName: "audit", version: "v1" }),
        pgCtx([managed()], functionInUse),
      );
    expect(drop(false)).toMatchObject({
      statements: ['DROP TRIGGER "audit" ON "shop"."orders"', `DROP FUNCTION "shop"."${fn}"()`],
      destructive: true,
    });
    expect(drop(true).statements).toEqual(['DROP TRIGGER "audit" ON "shop"."orders"']);
  });

  test("an unmanaged trigger can be dropped but not replaced", () => {
    const unmanaged = existing({
      functionName: "audit_fn",
      editable: false,
      reason: "Uses a function Dpilot didn't create.",
    });
    const drop = buildTrigger(
      "postgres",
      request({ ref: pgRef, op: "drop", originalName: "audit", version: "v1" }),
      pgCtx([unmanaged]),
    );
    expect(drop.statements).toEqual(['DROP TRIGGER "audit" ON "shop"."orders"']);
    const replace = () =>
      buildTrigger(
        "postgres",
        request({
          ref: pgRef,
          op: "replace",
          originalName: "audit",
          version: "v1",
          trigger: pgInput(),
        }),
        pgCtx([unmanaged]),
      );
    expect(code(replace)).toBe("unsupported");
    expect(replace).toThrow("Dpilot didn't create");
  });

  test("truncate event only on statement level", () => {
    const attempt = (extra: Partial<TriggerInput>) =>
      code(() =>
        buildTrigger("postgres", request({ ref: pgRef, trigger: pgInput(extra) }), pgCtx()),
      );
    expect(attempt({ events: ["truncate"], level: "row" })).toBe("invalid_request");
    expect(attempt({ events: ["truncate"], level: "statement" })).toBe("none");
    expect(attempt({ timing: "instead_of" })).toBe("invalid_request");
    expect(attempt({ name: "é".repeat(32) })).toBe("invalid_request");
  });

  test("orders and de-duplicates events", () => {
    const [, , trigger] = buildTrigger(
      "postgres",
      request({
        ref: pgRef,
        trigger: pgInput({ events: ["delete", "insert", "delete"] }),
      }),
      pgCtx(),
    ).statements;
    expect(trigger).toContain("AFTER INSERT OR DELETE ON");
  });
});

describe("any dialect", () => {
  test("rejects a stale trigger version", () => {
    for (const op of ["replace", "drop"] as const) {
      expect(
        code(() =>
          buildTrigger(
            "mysql",
            request({ op, originalName: "audit", version: "old" }),
            mysqlCtx([existing()]),
          ),
        ),
      ).toBe("stale_design");
    }
  });

  test("checks version, existence and name clashes", () => {
    const run = (extra: Partial<TriggerOpRequest>, triggers: TriggerDesign[]) =>
      code(() => buildTrigger("mysql", request(extra), mysqlCtx(triggers)));
    expect(run({ version: "v1" }, [])).toBe("invalid_request");
    expect(run({}, [existing()])).toBe("invalid_request");
    expect(run({ op: "drop", originalName: "gone", version: "v1" }, [existing()])).toBe(
      "not_found",
    );
    expect(run({ op: "drop", originalName: "audit", version: null }, [existing()])).toBe(
      "invalid_request",
    );
    const other = existing({ name: "other" });
    const rename = request({
      op: "replace",
      originalName: "other",
      version: "v1",
      trigger: input(),
    });
    expect(code(() => buildTrigger("mysql", rename, mysqlCtx([existing(), other])))).toBe(
      "invalid_request",
    );
  });
});

describe("shared and leftover functions", () => {
  const replaceRequest = () =>
    request({
      ref: pgRef,
      op: "replace",
      originalName: "audit",
      version: "v1",
      trigger: pgInput({ body: "BEGIN RETURN OLD; END" }),
    });

  test("replacing a trigger whose function is shared leaves that function alone", () => {
    const { statements } = buildTrigger("postgres", replaceRequest(), pgCtx([managed()], true));
    const fresh = `${fn}_1`;
    expect(statements.join("\n")).not.toContain("OR REPLACE");
    expect(statements.some((s) => s.startsWith("DROP FUNCTION"))).toBe(false);
    expect(statements[1]).toContain(`CREATE FUNCTION "shop"."${fresh}"()`);
    expect(statements[3]).toContain(`EXECUTE FUNCTION "shop"."${fresh}"()`);
  });

  test("a create never reuses a function name that already exists", () => {
    const { statements } = buildTrigger(
      "postgres",
      request({ ref: pgRef, trigger: pgInput() }),
      pgCtx([], false, [fn, `${fn}_1`]),
    );
    expect(statements[0]).toContain(`CREATE FUNCTION "shop"."${fn}_2"()`);
  });
});

describe("MySQL firing order", () => {
  const sibling = (name: string, extra: Partial<TriggerDesign> = {}) =>
    existing({ name, version: `v-${name}`, ...extra });
  const replace = (triggers: TriggerDesign[], extra: Partial<TriggerInput> = {}) =>
    buildTrigger(
      "mysql",
      request({
        op: "replace",
        originalName: "b",
        version: "v-b",
        trigger: input({ name: "b", ...extra }),
      }),
      mysqlCtx(triggers),
    ).statements[1];

  test("replace keeps its place by preceding the next trigger on the same event", () => {
    const others = [sibling("a"), sibling("b"), sibling("x", { events: ["update"] }), sibling("c")];
    expect(replace(others)).toBe(
      "CREATE TRIGGER `b` AFTER INSERT ON `orders` FOR EACH ROW PRECEDES `c` SET @n = 1",
    );
  });

  test("the last trigger, or one that changes timing or event, needs no clause", () => {
    const list = [sibling("a"), sibling("b")];
    expect(replace(list)).not.toContain("PRECEDES");
    const withNext = [sibling("b"), sibling("c")];
    expect(replace(withNext, { timing: "before" })).not.toContain("PRECEDES");
    expect(replace(withNext, { events: ["delete"] })).not.toContain("PRECEDES");
  });
});
