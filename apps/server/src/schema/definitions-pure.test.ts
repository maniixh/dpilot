import { describe, expect, test } from "bun:test";
import type { DefinitionKind, Dialect } from "@dpilot/shared";
import { checkDefinition } from "./definition-check.ts";
import { buildDefinitionStatements } from "./definition-ddl.ts";
import { SchemaError } from "./types.ts";

type Same = { name: string } | null;

function check(
  text: string,
  dialect: Dialect,
  kind: DefinitionKind,
  options: {
    schema?: string | null;
    same?: Same;
    backslashEscapes?: boolean;
    standardStrings?: boolean;
  } = {},
) {
  const fallback = dialect === "mysql" ? null : "public";
  const schema = options.schema === undefined ? fallback : options.schema;
  return checkDefinition(text, dialect, {
    kind,
    db: "shop",
    schema,
    same: options.same ?? null,
    backslashEscapes: options.backslashEscapes ?? true,
    standardStrings: options.standardStrings ?? true,
  });
}

function rejects(run: () => unknown, message: RegExp): void {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(SchemaError);
    expect((error as SchemaError).code).toBe("invalid_request");
    expect((error as SchemaError).message).toMatch(message);
    return;
  }
  throw new Error("expected checkDefinition to throw");
}

describe("checkDefinition accepts", () => {
  test("a MySQL view, qualified with the open database", () => {
    const checked = check("CREATE VIEW shop.v AS SELECT 1", "mysql", "view");
    expect(checked).toEqual({
      kind: "view",
      name: "v",
      orReplace: false,
      body: "CREATE VIEW shop.v AS SELECT 1",
    });
  });

  test("DEFINER and SQL SECURITY clauses", () => {
    const text = "CREATE DEFINER=`root`@`%` SQL SECURITY INVOKER VIEW v AS SELECT 1";
    expect(check(text, "mysql", "view")).toMatchObject({ name: "v", orReplace: false });
    const algorithm =
      "CREATE OR REPLACE ALGORITHM=MERGE DEFINER=CURRENT_USER() VIEW `v` AS SELECT 1";
    expect(check(algorithm, "mysql", "view")).toMatchObject({ name: "v", orReplace: true });
  });

  test("a MySQL compound procedure as one statement", () => {
    const text = "CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END";
    expect(check(text, "mysql", "procedure")).toEqual({
      kind: "procedure",
      name: "p",
      orReplace: false,
      body: text,
    });
  });

  test("a trailing semicolon is stripped", () => {
    const text = "CREATE PROCEDURE p() BEGIN SELECT 1; END;\n";
    expect(check(text, "mysql", "procedure").body).toBe(
      "CREATE PROCEDURE p() BEGIN SELECT 1; END",
    );
    expect(check("CREATE VIEW v AS SELECT 1;", "mysql", "view").body).toBe(
      "CREATE VIEW v AS SELECT 1",
    );
  });

  test("nested IF, CASE, WHILE and LOOP bodies", () => {
    const text = `CREATE PROCEDURE p(IN n INT)
BEGIN
  DECLARE i INT DEFAULT 0;
  IF n > 1 THEN SET i = 1; ELSEIF n = 0 THEN SET i = 2; ELSE SET i = 3; END IF;
  CASE n WHEN 1 THEN SET i = 1; ELSE SET i = 2; END CASE;
  WHILE i < 3 DO SET i = i + 1; END WHILE;
  lbl: LOOP SET i = i + 1; LEAVE lbl; END LOOP lbl;
  SELECT CASE WHEN i = 1 THEN 'a' ELSE 'b' END, IF(i > 1, 1, 2);
END`;
    expect(check(text, "mysql", "procedure").name).toBe("p");
  });

  test("a MySQL procedure whose body is a single compound statement without BEGIN", () => {
    const text = "CREATE PROCEDURE p(IN n INT) IF n > 1 THEN SELECT 1; SELECT 2; END IF";
    expect(check(text, "mysql", "procedure").name).toBe("p");
  });

  test("a MySQL body after RETURNS and characteristics, and a handler block", () => {
    const text = `CREATE FUNCTION f(a INT) RETURNS VARCHAR(10) CHARACTER SET utf8mb4 DETERMINISTIC
COMMENT 'x' SQL SECURITY INVOKER
BEGIN
  DECLARE CONTINUE HANDLER FOR NOT FOUND BEGIN SET @a = 1; SET @b = 2; END;
  SET @c = 3;
  RETURN 'x';
END`;
    expect(check(text, "mysql", "function").name).toBe("f");
    const labelled = "CREATE PROCEDURE p() lbl: BEGIN SELECT 1; SELECT 2; END lbl";
    expect(check(labelled, "mysql", "procedure").name).toBe("p");
  });

  test("a PostgreSQL BEGIN ATOMIC body with CASE", () => {
    const text =
      "CREATE FUNCTION public.f(a int) RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT CASE WHEN a > 1 THEN 1 ELSE 2 END; SELECT 2; END";
    expect(check(text, "postgres", "function").name).toBe("f");
  });

  test("a MySQL REPEAT loop and a CASE expression in a function", () => {
    const loop =
      "CREATE PROCEDURE p() BEGIN DECLARE i INT DEFAULT 0; REPEAT SET i = i + 1; UNTIL i > 2 END REPEAT; END";
    expect(check(loop, "mysql", "procedure").name).toBe("p");
    const fn = "CREATE FUNCTION f(a INT) RETURNS INT RETURN CASE WHEN a THEN 1 ELSE 2 END";
    expect(check(fn, "mysql", "function").name).toBe("f");
  });

  test("a MySQL string with a backslash escape when the server reads escapes", () => {
    const text = "CREATE VIEW v AS SELECT 'a\\nb' AS x";
    expect(check(text, "mysql", "view", { backslashEscapes: true }).body).toBe(text);
  });

  test("PostgreSQL ignores the backslash setting", () => {
    const text = 'CREATE VIEW public.v AS SELECT \'a\\b\' AS x, 1 AS "c\\d"';
    const checked = check(text, "postgres", "view", { backslashEscapes: false });
    expect(checked.body).toBe(text);
  });

  test("PostgreSQL plain strings with backslashes when strings are standard", () => {
    const probe = "CREATE VIEW public.v AS SELECT '\\''; DROP TABLE t; -- ' AS x";
    const checked = check(probe, "postgres", "view", { standardStrings: true });
    expect(checked.body).toBe(probe);
    const plain = "CREATE VIEW public.v AS SELECT 'a\\nb' AS x";
    expect(check(plain, "postgres", "view", { standardStrings: true }).body).toBe(plain);
  });

  test("PostgreSQL E-strings and dollar quotes with backslashes, whatever the mode", () => {
    for (const standardStrings of [true, false]) {
      const escaped = "CREATE VIEW public.v AS SELECT E'a\\nb' AS x";
      expect(check(escaped, "postgres", "view", { standardStrings }).body).toBe(escaped);
      const dollar =
        "CREATE FUNCTION public.f() RETURNS text LANGUAGE sql AS $$ SELECT 'a\\b' $$";
      expect(check(dollar, "postgres", "function", { standardStrings }).body).toBe(dollar);
    }
  });

  test("a PostgreSQL E-string followed by an operator and a plain string", () => {
    const text = "CREATE VIEW public.v AS SELECT E'a' || 'b' AS x";
    expect(check(text, "postgres", "view", { standardStrings: true }).body).toBe(text);
  });

  test("placeholder look-alikes inside strings, comments, names and dollar quotes", () => {
    const mysql = "CREATE VIEW v AS SELECT '?' AS `?`, \"?\" AS y";
    expect(check(`${mysql} -- ?\n`, "mysql", "view").body).toBe(mysql);
    const pg =
      "CREATE FUNCTION public.f(a int) RETURNS int LANGUAGE sql AS $$ SELECT $1 $$ /* $2 */";
    expect(check(pg, "postgres", "function").body).toContain("$$ SELECT $1 $$");
    const tagged = "CREATE VIEW public.v AS SELECT $t$ $1 $t$ AS \"$1\", '$1' AS z";
    expect(check(tagged, "postgres", "view").body).toBe(tagged);
  });

  test("MySQL ignores the standard-strings setting", () => {
    const text = "CREATE VIEW v AS SELECT 'a\\nb' AS x";
    expect(check(text, "mysql", "view", { standardStrings: false }).body).toBe(text);
  });

  test("executable-comment markers inside strings and plain comments are fine", () => {
    expect(check("CREATE VIEW v AS SELECT '/*!' AS a /* note */", "mysql", "view").name).toBe("v");
    expect(check("CREATE VIEW `/*!` AS SELECT '/*M! x */'", "mysql", "view").name).toBe("/*!");
  });

  test("a MySQL function", () => {
    const text = "CREATE FUNCTION f(a INT) RETURNS INT DETERMINISTIC RETURN a + 1";
    expect(check(text, "mysql", "function")).toMatchObject({ kind: "function", name: "f" });
  });

  test("a PostgreSQL function with a dollar-quoted body", () => {
    const text =
      "CREATE OR REPLACE FUNCTION public.f(a int) RETURNS int LANGUAGE sql AS $$ SELECT a; SELECT 1 $$";
    expect(check(text, "postgres", "function")).toEqual({
      kind: "function",
      name: "f",
      orReplace: true,
      body: text,
    });
  });

  test("a PostgreSQL SQL-standard function body", () => {
    const text =
      "CREATE FUNCTION public.f() RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT 1; SELECT 2; END";
    expect(check(text, "postgres", "function").name).toBe("f");
  });

  test("a PostgreSQL materialized view and procedure", () => {
    const view = "CREATE MATERIALIZED VIEW public.mv AS SELECT 1";
    expect(check(view, "postgres", "materialized_view")).toMatchObject({
      kind: "materialized_view",
      name: "mv",
    });
    const procedure = "CREATE PROCEDURE public.p() LANGUAGE sql AS $$ SELECT 1 $$";
    expect(check(procedure, "postgres", "procedure").name).toBe("p");
  });

  test("PostgreSQL folds names the way the engine does", () => {
    expect(check('CREATE VIEW public."Mixed Case" AS SELECT 1', "postgres", "view").name).toBe(
      "Mixed Case",
    );
    expect(check("CREATE VIEW PUBLIC.Upper AS SELECT 1", "postgres", "view").name).toBe("upper");
    expect(
      check('CREATE VIEW public."Upper" AS SELECT 1', "postgres", "view", {
        same: { name: "Upper" },
      }).name,
    ).toBe("Upper");
  });

  test("MySQL compares routine names case-insensitively when editing", () => {
    const text = "CREATE PROCEDURE P() SELECT 1";
    expect(check(text, "mysql", "procedure", { same: { name: "p" } }).name).toBe("P");
    const fn = "CREATE FUNCTION F() RETURNS INT RETURN 1";
    expect(check(fn, "mysql", "function", { same: { name: "f" } }).name).toBe("F");
  });

  test("MySQL compares view names exactly when editing", () => {
    // With lower_case_table_names=0, `orders` is a different view from `Orders`.
    rejects(
      () => check("CREATE VIEW orders AS SELECT 1", "mysql", "view", { same: { name: "Orders" } }),
      /Create it as new, then drop the old one/,
    );
    const same = check("CREATE VIEW Orders AS SELECT 1", "mysql", "view", {
      same: { name: "Orders" },
    });
    expect(same.name).toBe("Orders");
  });

  test("leading comments before CREATE are dropped from the body", () => {
    const checked = check("-- note\nCREATE VIEW v AS SELECT 1", "mysql", "view");
    expect(checked.body).toBe("CREATE VIEW v AS SELECT 1");
  });
});

describe("checkDefinition rejects", () => {
  test("two statements", () => {
    rejects(() => check("CREATE VIEW v AS SELECT 1; SELECT 2", "mysql", "view"), /one statement/);
    rejects(
      () => check("CREATE PROCEDURE p() BEGIN SELECT 1; END; SELECT 2", "mysql", "procedure"),
      /one statement/,
    );
    rejects(
      () => check("CREATE VIEW public.v AS SELECT 1; DROP TABLE t", "postgres", "view"),
      /one statement/,
    );
  });

  test("a second statement hidden behind a non-reserved word used as a name", () => {
    const smuggled = [
      "CREATE PROCEDURE p() SELECT 1 AS begin; DROP TABLE t",
      "CREATE PROCEDURE p() SELECT 1 AS begin; DROP TABLE t; SELECT 1 AS end",
      "CREATE PROCEDURE p(IN begin INT) SELECT 1; DROP TABLE t",
      "CREATE PROCEDURE p() SELECT 1 begin; DROP TABLE t",
    ];
    for (const text of smuggled) rejects(() => check(text, "mysql", "procedure"), /one statement/);
    const postgres = [
      "CREATE FUNCTION public.f(begin int) RETURNS int LANGUAGE sql AS $$ SELECT 1 $$; DROP TABLE t",
      "CREATE FUNCTION public.f(loop int) RETURNS int LANGUAGE sql AS $$ SELECT 1 $$; DROP TABLE t",
      "CREATE FUNCTION public.f(begin atomic) RETURNS int LANGUAGE sql AS $$ SELECT 1 $$; DROP TABLE t",
      "CREATE FUNCTION public.f(while int) RETURNS int LANGUAGE sql AS $$ SELECT 1 $$; DROP TABLE t; SELECT 1 AS end",
    ];
    for (const text of postgres)
      rejects(() => check(text, "postgres", "function"), /one statement/);
  });

  test("a second statement hidden behind CASE expressions, handlers or nested ATOMIC", () => {
    const mysql = [
      "CREATE PROCEDURE p() SELECT CASE WHEN 1 THEN begin END; DROP TABLE t",
      "CREATE PROCEDURE p() SELECT CASE WHEN 1 THEN 1 ELSE begin END FROM t; DROP TABLE t",
      "CREATE PROCEDURE p() SELECT CASE WHEN a THEN IF(1,2,3) WHEN b THEN 4 END; DROP TABLE t",
      "CREATE PROCEDURE p() BEGIN DECLARE CONTINUE HANDLER FOR NOT FOUND SELECT 1 AS begin; END; DROP TABLE t",
      "CREATE PROCEDURE p() BEGIN DECLARE EXIT HANDLER FOR SQLEXCEPTION SET @a = begin; END; DROP TABLE t",
    ];
    for (const text of mysql) rejects(() => check(text, "mysql", "procedure"), /one statement/);
    const postgres =
      "CREATE FUNCTION public.f() RETURNS int LANGUAGE sql BEGIN ATOMIC WITH begin AS (SELECT 1) SELECT 1 FROM begin atomic; END; DROP TABLE t";
    rejects(() => check(postgres, "postgres", "function"), /one statement/);
  });

  test("blocks that don't line up are refused", () => {
    const text = [
      "CREATE PROCEDURE p() BEGIN SELECT 1",
      "CREATE PROCEDURE p() BEGIN SELECT 1; END END",
      "CREATE PROCEDURE p() BEGIN IF 1 THEN SELECT 1; END LOOP; END",
      "CREATE PROCEDURE p() IF 1 THEN SELECT 1; END",
    ];
    for (const sql of text) rejects(() => check(sql, "mysql", "procedure"), /line up/);
    rejects(
      () =>
        check(
          "CREATE FUNCTION public.f() RETURNS int LANGUAGE sql BEGIN ATOMIC SELECT 1 AS case; END",
          "postgres",
          "function",
        ),
      /line up/,
    );
  });

  test("MySQL executable comments", () => {
    const procedure = [
      "CREATE PROCEDURE p() /*!99999 BEGIN */ SELECT 1; DROP TABLE t; /*!99999 END */",
      "CREATE PROCEDURE p() /*M! BEGIN */ SELECT 1; DROP TABLE t; /*M! END */",
      "CREATE PROCEDURE p() SELECT 1 /*!99999 ' */; DROP TABLE t; /*!99999 ' */",
      "CREATE PROCEDURE p() /*! SELECT 1 */",
    ];
    for (const text of procedure) rejects(() => check(text, "mysql", "procedure"), /executable/);
    const view = "CREATE VIEW v AS SELECT 1 /*!99999 ' */; DROP TABLE t; /*!99999 ' */";
    rejects(() => check(view, "mysql", "view"), /executable/);
    rejects(() => check("CREATE VIEW v AS SELECT 1 /*! + 1 */", "mysql", "view"), /executable/);
  });

  test("the executable-comment message reads exactly", () => {
    try {
      check("CREATE PROCEDURE p() /*! SELECT 1 */", "mysql", "procedure");
    } catch (error) {
      expect((error as SchemaError).message).toBe(
        "Remove executable comments (/*! … */) from the definition.",
      );
      return;
    }
    throw new Error("expected checkDefinition to throw");
  });

  test("a backslash smuggle under NO_BACKSLASH_ESCAPES", () => {
    const off = { backslashEscapes: false };
    const smuggle = "CREATE PROCEDURE p() SELECT '\\'; DROP TABLE t; -- '";
    rejects(
      () => check(smuggle, "mysql", "procedure", off),
      /^This server treats backslashes in strings literally \(NO_BACKSLASH_ESCAPES\); remove backslashes from quoted text\.$/,
    );
    const view = "CREATE VIEW v AS SELECT '\\'; DROP TABLE t; -- '";
    rejects(() => check(view, "mysql", "view", off), /NO_BACKSLASH_ESCAPES/);
    rejects(
      () => check("CREATE VIEW v AS SELECT 'a\\nb' AS x", "mysql", "view", off),
      /NO_BACKSLASH_ESCAPES/,
    );
  });

  test("the smuggle text with backslash escapes on never yields a second statement", () => {
    // With escapes on, the server reads '\'; DROP TABLE t; -- ' as one string, as the checker
    // does, so the text is one statement and its body keeps the whole string.
    const smuggle = "CREATE PROCEDURE p() SELECT '\\'; DROP TABLE t; -- '";
    const checked = check(smuggle, "mysql", "procedure", { backslashEscapes: true });
    expect(checked.body).toBe(smuggle);
    const two = "CREATE PROCEDURE p() SELECT '\\''; DROP TABLE t; -- '";
    rejects(() => check(two, "mysql", "procedure", { backslashEscapes: true }), /one statement/);
  });

  test("a PostgreSQL backslash smuggle with standard_conforming_strings off", () => {
    const probe = "CREATE VIEW public.v AS SELECT '\\''; DROP TABLE t; -- ' AS x";
    rejects(
      () => check(probe, "postgres", "view", { standardStrings: false }),
      /^This server reads backslashes in strings as escapes \(standard_conforming_strings is off\); remove backslashes from quoted text or use E'…'\.$/,
    );
    const plain = "CREATE VIEW public.v AS SELECT 'a\\nb' AS x";
    rejects(
      () => check(plain, "postgres", "view", { standardStrings: false }),
      /standard_conforming_strings/,
    );
  });

  test("a PostgreSQL E-string continued on the next line", () => {
    const message = /^Put an E-string on one line; continued E-strings aren't supported\.$/;
    const split = "CREATE VIEW public.v AS SELECT E'a'\n'\\''; DROP TABLE t; -- ' AS x";
    rejects(() => check(split, "postgres", "view", { standardStrings: true }), message);
    const commented = "CREATE VIEW public.v AS SELECT E'a' -- c\n'\\''; DROP TABLE t; -- ' AS x";
    rejects(() => check(commented, "postgres", "view", { standardStrings: true }), message);
  });

  test("bind placeholders outside strings, comments and quoted names", () => {
    const message = /^Remove parameter placeholders \(\? or \$1\) from the definition\.$/;
    rejects(() => check("CREATE VIEW v AS SELECT ? AS x", "mysql", "view"), message);
    rejects(() => check("CREATE PROCEDURE p() SELECT ?", "mysql", "procedure"), message);
    rejects(() => check("CREATE VIEW public.v AS SELECT $1 AS x", "postgres", "view"), message);
    rejects(
      () => check("CREATE VIEW public.v AS SELECT $12::int AS x", "postgres", "view"),
      message,
    );
  });

  test("a double-quoted token with a backslash, whatever the mode", () => {
    for (const backslashEscapes of [true, false]) {
      const smuggle = 'CREATE PROCEDURE p() SELECT "\\"; DROP TABLE t; -- "';
      rejects(() => check(smuggle, "mysql", "procedure", { backslashEscapes }), /double-quoted/);
      rejects(
        () => check('CREATE VIEW v AS SELECT "a\\nb" AS x', "mysql", "view", { backslashEscapes }),
        /double-quoted/,
      );
    }
  });

  test("empty text", () => {
    rejects(() => check("  -- nothing\n", "mysql", "view"), /Write the definition/);
  });

  test("something that is not a view or routine", () => {
    rejects(() => check("CREATE TABLE t (a int)", "mysql", "view"), /CREATE VIEW/);
    rejects(() => check("DROP VIEW v", "mysql", "view"), /CREATE VIEW/);
    rejects(
      () => check("CREATE TEMP VIEW public.v AS SELECT 1", "postgres", "view"),
      /CREATE VIEW/,
    );
  });

  test("the wrong kind", () => {
    rejects(
      () => check("CREATE PROCEDURE p() SELECT 1", "mysql", "view"),
      /a procedure.*expected a view/,
    );
    rejects(
      () => check("CREATE VIEW public.v AS SELECT 1", "postgres", "materialized_view"),
      /a view.*expected a materialized view/,
    );
  });

  test("a different name when editing", () => {
    rejects(
      () => check("CREATE VIEW w AS SELECT 1", "mysql", "view", { same: { name: "v" } }),
      /Create it as new, then drop the old one/,
    );
    rejects(
      () =>
        check("CREATE VIEW public.w AS SELECT 1", "postgres", "view", { same: { name: "v" } }),
      /Create it as new, then drop the old one/,
    );
    rejects(
      () =>
        check('CREATE VIEW public."V" AS SELECT 1', "postgres", "view", { same: { name: "v" } }),
      /Create it as new/,
    );
  });

  test("a PostgreSQL unqualified name", () => {
    rejects(
      () => check("CREATE VIEW v AS SELECT 1", "postgres", "view"),
      /Qualify the name as `public\.v`/,
    );
  });

  test("a name qualified with another schema or database", () => {
    rejects(() => check("CREATE VIEW other.v AS SELECT 1", "mysql", "view"), /database/);
    rejects(
      () => check("CREATE VIEW other.v AS SELECT 1", "postgres", "view"),
      /open here is "public"/,
    );
    rejects(() => check("CREATE VIEW a.b.v AS SELECT 1", "mysql", "view"), /name/);
  });

  test("IF NOT EXISTS and OR REPLACE on a materialized view", () => {
    rejects(
      () => check("CREATE PROCEDURE IF NOT EXISTS p() SELECT 1", "mysql", "procedure"),
      /IF NOT EXISTS/,
    );
    rejects(
      () =>
        check(
          "CREATE OR REPLACE MATERIALIZED VIEW public.m AS SELECT 1",
          "postgres",
          "materialized_view",
        ),
      /OR REPLACE/,
    );
  });

  test("text over 1 MB", () => {
    const text = `CREATE VIEW v AS SELECT '${"x".repeat(1_048_576)}'`;
    rejects(() => check(text, "mysql", "view"), /1 MB/);
  });
});

const checked = (kind: DefinitionKind, body: string, name = "x", orReplace = false) => ({
  kind,
  name,
  orReplace,
  body,
});

describe("buildDefinitionStatements create", () => {
  test("sends the checked text as written", () => {
    const body = "CREATE VIEW v AS SELECT 1";
    expect(
      buildDefinitionStatements("create", "mysql", {
        checked: checked("view", body),
        kind: "view",
        schema: null,
        name: "v",
        args: null,
      }),
    ).toEqual({
      statements: [body],
      destructive: false,
      destructiveReasons: [],
      warnings: [],
      atomic: false,
    });
  });

  test("needs a checked definition", () => {
    expect(() =>
      buildDefinitionStatements("create", "mysql", {
        checked: null,
        kind: "view",
        schema: null,
        name: "v",
        args: null,
      }),
    ).toThrow(SchemaError);
  });
});

describe("buildDefinitionStatements replace", () => {
  test("a view is normalised to CREATE OR REPLACE VIEW", () => {
    const built = buildDefinitionStatements("replace", "mysql", {
      checked: checked("view", "CREATE ALGORITHM=MERGE VIEW v AS SELECT 1", "v"),
      kind: "view",
      schema: null,
      name: "v",
      args: null,
    });
    expect(built.statements).toEqual(["CREATE OR REPLACE ALGORITHM=MERGE VIEW v AS SELECT 1"]);
    expect(built.destructive).toBe(false);
  });

  test("a view that already says OR REPLACE is untouched", () => {
    const body = "CREATE OR REPLACE VIEW public.v AS SELECT 1";
    const built = buildDefinitionStatements("replace", "postgres", {
      checked: checked("view", body, "v", true),
      kind: "view",
      schema: "public",
      name: "v",
      args: null,
    });
    expect(built.statements).toEqual([body]);
  });

  test("a PostgreSQL routine is CREATE OR REPLACE and not destructive", () => {
    const built = buildDefinitionStatements("replace", "postgres", {
      checked: checked(
        "function",
        "CREATE FUNCTION public.f() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql",
        "f",
      ),
      kind: "function",
      schema: "public",
      name: "f",
      args: "",
    });
    expect(built).toEqual({
      statements: [
        "CREATE OR REPLACE FUNCTION public.f() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql",
      ],
      destructive: false,
      destructiveReasons: [],
      warnings: [],
      atomic: false,
    });
  });

  test("a MySQL routine is dropped first, with two reasons", () => {
    const built = buildDefinitionStatements("replace", "mysql", {
      checked: checked("procedure", "CREATE PROCEDURE p() SELECT 1", "p"),
      kind: "procedure",
      schema: null,
      name: "p",
      args: null,
    });
    expect(built).toEqual({
      statements: ["DROP PROCEDURE `p`", "CREATE PROCEDURE p() SELECT 1"],
      destructive: true,
      destructiveReasons: [
        "Drops the procedure first; grants on it are lost.",
        "If the create fails, the procedure stays dropped.",
      ],
      warnings: [],
      atomic: false,
    });
    const fn = buildDefinitionStatements("replace", "mysql", {
      checked: checked("function", "CREATE FUNCTION f() RETURNS INT RETURN 1", "f"),
      kind: "function",
      schema: null,
      name: "f",
      args: null,
    });
    expect(fn.statements[0]).toBe("DROP FUNCTION `f`");
    expect(fn.destructiveReasons[0]).toBe("Drops the function first; grants on it are lost.");
  });

  test("a PostgreSQL materialized view is dropped and created atomically", () => {
    const body = "CREATE MATERIALIZED VIEW public.mv AS SELECT 1";
    const built = buildDefinitionStatements("replace", "postgres", {
      checked: checked("materialized_view", body, "mv"),
      kind: "materialized_view",
      schema: "public",
      name: "mv",
      args: null,
    });
    expect(built).toEqual({
      statements: ['DROP MATERIALIZED VIEW "public"."mv"', body],
      destructive: true,
      destructiveReasons: [
        "Drops the materialized view first; its indexes must be recreated and its data is re-materialised.",
      ],
      warnings: [],
      atomic: true,
    });
  });

  test("needs a checked definition", () => {
    expect(() =>
      buildDefinitionStatements("replace", "mysql", {
        checked: null,
        kind: "view",
        schema: null,
        name: "v",
        args: null,
      }),
    ).toThrow(SchemaError);
  });
});

describe("buildDefinitionStatements drop", () => {
  const drop = (dialect: Dialect, kind: DefinitionKind, name: string, args: string | null) =>
    buildDefinitionStatements("drop", dialect, {
      checked: null,
      kind,
      schema: dialect === "postgres" ? "public" : null,
      name,
      args,
    });

  test("never uses CASCADE", () => {
    for (const built of [
      drop("mysql", "view", "v", null),
      drop("postgres", "materialized_view", "mv", null),
      drop("mysql", "procedure", "p", null),
    ]) {
      expect(built.statements.join(" ")).not.toMatch(/CASCADE/i);
      expect(built.destructive).toBe(true);
      expect(built.atomic).toBe(false);
    }
  });

  test("each kind and dialect", () => {
    expect(drop("mysql", "view", "v", null).statements).toEqual(["DROP VIEW `v`"]);
    expect(drop("mysql", "procedure", "p", null).statements).toEqual(["DROP PROCEDURE `p`"]);
    expect(drop("mysql", "function", "f", null).statements).toEqual(["DROP FUNCTION `f`"]);
    expect(drop("postgres", "view", "v", null).statements).toEqual(['DROP VIEW "public"."v"']);
    expect(drop("postgres", "materialized_view", "mv", null).statements).toEqual([
      'DROP MATERIALIZED VIEW "public"."mv"',
    ]);
  });

  test("PostgreSQL routines carry their identity arguments", () => {
    expect(drop("postgres", "function", "price", "integer").statements).toEqual([
      'DROP FUNCTION "public"."price"(integer)',
    ]);
    expect(drop("postgres", "procedure", "run", "").statements).toEqual([
      'DROP PROCEDURE "public"."run"()',
    ]);
    expect(drop("postgres", "function", "f", "a integer, b text").statements).toEqual([
      'DROP FUNCTION "public"."f"(a integer, b text)',
    ]);
  });

  test("identity arguments can't end the statement", () => {
    for (const args of ["integer); DROP TABLE t; --", "integer) CASCADE --", "a -- x"]) {
      expect(() => drop("postgres", "function", "f", args)).toThrow(SchemaError);
    }
  });

  test("names are quoted", () => {
    expect(drop("mysql", "view", "we`ird", null).statements).toEqual(["DROP VIEW `we``ird`"]);
  });
});
