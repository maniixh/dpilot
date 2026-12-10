import { describe, expect, test } from "bun:test";
import type { RoutineDetails, RoutineParam, RoutineValue } from "@dpilot/shared";
import { buildRefresh, buildRoutineCall } from "./routine-call.ts";
import { SchemaError } from "./types.ts";

const MYSQL = { literal: { dialect: "mysql", backslashEscapes: true }, db: "shop" } as const;
const PG = { literal: { dialect: "postgres", standardStrings: true }, db: "app" } as const;

function param(
  name: string | null,
  mode: RoutineParam["mode"],
  type: string,
  fallback: string | null = null,
): RoutineParam {
  return { name, mode, type, default: fallback };
}

function details(
  kind: "procedure" | "function",
  name: string,
  params: RoutineParam[],
  schema: string | null,
  extra: Partial<RoutineDetails> = {},
): RoutineDetails {
  return {
    ref: { schema, kind, name, args: null },
    params,
    returns: kind === "function" ? "integer" : null,
    returnsSet: false,
    returnColumns: null,
    language: "sql",
    security: "invoker",
    deterministic: null,
    volatility: null,
    dataAccess: null,
    comment: "",
    owner: "",
    definition: null,
    definitionNote: null,
    trigger: false,
    managedTrigger: false,
    version: "v",
    ...extra,
  };
}

const value = (text: string): RoutineValue => ({ kind: "value", text });
const NULL: RoutineValue = { kind: "null" };
const DEFAULT: RoutineValue = { kind: "default" };

function refused(run: () => unknown): void {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(SchemaError);
    expect((error as SchemaError).code).toBe("invalid_request");
    return;
  }
  throw new Error("expected a SchemaError");
}

describe("buildRoutineCall on MySQL", () => {
  test("calls a procedure through session variables for OUT and INOUT parameters", () => {
    const procedure = details(
      "procedure",
      "p",
      [param("a", "in", "int"), param("b", "out", "int"), param("c", "inout", "text")],
      null,
    );
    expect(buildRoutineCall(procedure, [value("5"), value("x")], MYSQL)).toEqual([
      "SET @dpilot_out_2 = 'x'",
      "CALL `shop`.`p`('5', @dpilot_out_1, @dpilot_out_2)",
      "SELECT @dpilot_out_1 AS `b`, @dpilot_out_2 AS `c`",
    ]);
  });

  test("calls a procedure without OUT parameters as one statement", () => {
    const procedure = details("procedure", "p", [param("a", "in", "int")], null);
    expect(buildRoutineCall(procedure, [NULL], MYSQL)).toEqual(["CALL `shop`.`p`(NULL)"]);
  });

  test("selects a function result", () => {
    const fn = details("function", "f", [param("a", "in", "int")], null);
    expect(buildRoutineCall(fn, [value("5")], MYSQL)).toEqual([
      "SELECT `shop`.`f`('5') AS `result`",
    ]);
  });

  test("refuses default on MySQL", () => {
    const fn = details("function", "f", [param("a", "in", "int", "1")], null);
    refused(() => buildRoutineCall(fn, [DEFAULT], MYSQL));
  });
});

describe("buildRoutineCall on PostgreSQL", () => {
  test("selects a scalar function with cast values", () => {
    const fn = details("function", "price", [param("id", "in", "integer")], "public");
    expect(buildRoutineCall(fn, [value("42")], PG)).toEqual([
      `SELECT "public"."price"('42'::integer) AS result`,
    ]);
  });

  test("selects from a set-returning or TABLE function", () => {
    const setReturning = details("function", "f", [param("a", "in", "integer")], "public", {
      returnsSet: true,
    });
    expect(buildRoutineCall(setReturning, [value("1")], PG)).toEqual([
      `SELECT * FROM "public"."f"('1'::integer)`,
    ]);
    const table = details("function", "g", [], "public", {
      returnColumns: [{ name: "x", type: "integer" }],
    });
    expect(buildRoutineCall(table, [], PG)).toEqual([`SELECT * FROM "public"."g"()`]);
  });

  test("calls a procedure with an OUT parameter", () => {
    const procedure = details(
      "procedure",
      "p",
      [param("a", "in", "integer"), param("b", "out", "text")],
      "s",
    );
    expect(buildRoutineCall(procedure, [value("1")], PG)).toEqual([
      `CALL "s"."p"('1'::integer, NULL::text)`,
    ]);
  });

  test("casts each value to its parameter type", () => {
    const fn = details(
      "function",
      "f",
      [
        param("a", "in", "text[]"),
        param("b", "in", '"My Type"'),
        param("c", "in", "public.mood"),
        param("d", "in", "numeric(10,2)"),
        param("e", "in", "character varying"),
        param("v", "variadic", "integer[]"),
      ],
      "s",
    );
    const values = ["{x}", "1", "happy", "1.5", "z", "{1}"].map(value);
    expect(buildRoutineCall(fn, values, PG)).toEqual([
      `SELECT "s"."f"('{x}'::text[], '1'::"My Type", 'happy'::public.mood, '1.5'::numeric(10,2), 'z'::character varying, VARIADIC '{1}'::integer[]) AS result`,
    ]);
  });

  test("casts catalog-shaped qualified and quoted types as written", () => {
    const cast = (type: string) =>
      buildRoutineCall(
        details("function", "f", [param("a", "in", type)], "s"),
        [value("1")],
        PG,
      )[0];
    for (const type of [
      '"My Type"',
      'public."My Type"',
      '"My Schema".mood',
      '"S"."T"[]',
      "timestamp(3) with time zone",
      "double precision",
      "character varying(10)",
      "integer[][3]",
    ]) {
      expect(cast(type)).toBe(`SELECT "s"."f"('1'::${type}) AS result`);
    }
  });

  test("refuses parameter types that are not catalog shaped", () => {
    for (const type of ["My Type", "integer or pg_sleep(10)", "a.b.c", "int; drop", ""]) {
      const fn = details("function", "f", [param("a", "in", type)], "s");
      refused(() => buildRoutineCall(fn, [value("1")], PG));
    }
  });

  test("keeps VARIADIC on a named variadic argument after a default", () => {
    const fn = details(
      "function",
      "f",
      [param("a", "in", "integer", "0"), param("rest", "variadic", "integer[]")],
      "s",
    );
    expect(buildRoutineCall(fn, [DEFAULT, value("{1,2}")], PG)).toEqual([
      `SELECT "s"."f"(VARIADIC "rest" => '{1,2}'::integer[]) AS result`,
    ]);
  });

  test("uses named notation after the first default", () => {
    const fn = details(
      "function",
      "f",
      [
        param("a", "in", "integer", "0"),
        param("b", "in", "integer"),
        param("c", "in", "integer", "3"),
      ],
      "s",
    );
    expect(buildRoutineCall(fn, [DEFAULT, value("1"), DEFAULT], PG)).toEqual([
      `SELECT "s"."f"("b" => '1'::integer) AS result`,
    ]);
    const first = details(
      "function",
      "f",
      [param("a", "in", "integer"), param("b", "in", "integer", "2")],
      "s",
    );
    expect(buildRoutineCall(first, [value("1"), DEFAULT], PG)).toEqual([
      `SELECT "s"."f"('1'::integer) AS result`,
    ]);
    const named = details(
      "function",
      "f",
      [param("a", "in", "integer", "0"), param("b", "in", "integer")],
      "s",
    );
    expect(buildRoutineCall(named, [DEFAULT, value("1")], PG)).toEqual([
      `SELECT "s"."f"("b" => '1'::integer) AS result`,
    ]);
  });

  test("writes NULL values", () => {
    const fn = details("function", "f", [param("a", "in", "integer")], "s");
    expect(buildRoutineCall(fn, [NULL], PG)).toEqual([`SELECT "s"."f"(NULL::integer) AS result`]);
    const mysql = details("function", "f", [param("a", "in", "int")], null);
    expect(buildRoutineCall(mysql, [NULL], MYSQL)).toEqual(["SELECT `shop`.`f`(NULL) AS `result`"]);
  });

  test("refuses default for a parameter without one", () => {
    const fn = details("function", "f", [param("a", "in", "integer")], "s");
    refused(() => buildRoutineCall(fn, [DEFAULT], PG));
  });

  test("refuses a default on an unnamed parameter followed by a value", () => {
    const fn = details(
      "function",
      "f",
      [param("a", "in", "integer", "0"), param(null, "in", "integer")],
      "s",
    );
    refused(() => buildRoutineCall(fn, [DEFAULT, value("1")], PG));
  });
});

describe("quoting", () => {
  const text = "it's \\ ok; --";

  test("quotes values with quotes, backslashes and semicolons in every mode", () => {
    const mysql = details("function", "f", [param("a", "in", "text")], null);
    const pg = details("function", "f", [param("a", "in", "text")], "s");
    const run = (d: RoutineDetails, literal: Parameters<typeof buildRoutineCall>[2]["literal"]) =>
      buildRoutineCall(d, [value(text)], { literal, db: "shop" })[0];
    expect(run(mysql, { dialect: "mysql", backslashEscapes: true })).toBe(
      "SELECT `shop`.`f`('it''s \\\\ ok; --') AS `result`",
    );
    expect(run(mysql, { dialect: "mysql", backslashEscapes: false })).toBe(
      "SELECT `shop`.`f`('it''s \\ ok; --') AS `result`",
    );
    expect(run(pg, { dialect: "postgres", standardStrings: true })).toBe(
      `SELECT "s"."f"('it''s \\ ok; --'::text) AS result`,
    );
    expect(run(pg, { dialect: "postgres", standardStrings: false })).toBe(
      `SELECT "s"."f"(E'it''s \\\\ ok; --'::text) AS result`,
    );
  });

  test("quotes identifiers with backticks and double quotes", () => {
    const mysql = details("procedure", "a`b", [param("c`d", "out", "int")], null);
    expect(buildRoutineCall(mysql, [], { ...MYSQL, db: "x`y" })).toEqual([
      "CALL `x``y`.`a``b`(@dpilot_out_1)",
      "SELECT @dpilot_out_1 AS `c``d`",
    ]);
    const pg = details(
      "function",
      'a"b',
      [param('p"q', "in", "integer", "1"), param('r"s', "in", "integer")],
      's"t',
    );
    expect(buildRoutineCall(pg, [DEFAULT, value("1")], PG)).toEqual([
      `SELECT "s""t"."a""b"("r""s" => '1'::integer) AS result`,
    ]);
  });
});

describe("value validation", () => {
  test("refuses a value count mismatch", () => {
    const fn = details("function", "f", [param("a", "in", "int"), param("b", "out", "int")], null);
    refused(() => buildRoutineCall(fn, [], MYSQL));
    refused(() => buildRoutineCall(fn, [value("1"), value("2")], MYSQL));
  });

  test("refuses more than 100 values", () => {
    const params = Array.from({ length: 101 }, () => param("a", "in", "int"));
    const fn = details("function", "f", params, null);
    refused(() =>
      buildRoutineCall(
        fn,
        params.map(() => value("1")),
        MYSQL,
      ),
    );
  });
});

describe("buildRefresh", () => {
  test("refreshes a materialized view, optionally concurrently", () => {
    const ref = { schema: "public", table: "mv" };
    expect(buildRefresh(ref, false)).toBe(`REFRESH MATERIALIZED VIEW "public"."mv"`);
    expect(buildRefresh(ref, true)).toBe(`REFRESH MATERIALIZED VIEW CONCURRENTLY "public"."mv"`);
    expect(buildRefresh({ schema: null, table: 'a"b' }, false)).toBe(
      `REFRESH MATERIALIZED VIEW "a""b"`,
    );
  });
});
