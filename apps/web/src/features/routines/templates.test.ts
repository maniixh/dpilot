import { describe, expect, test } from "bun:test";
import { checkDefinition } from "@dpilot/server/definition-check";
import type { DefinitionKind, Dialect } from "@dpilot/shared";
import {
  definitionTemplate,
  type NewDefinitionKind,
  newDefinitionKinds,
  templateKinds,
} from "./templates.ts";

const PLACES: { dialect: Dialect; db: string; schema: string | null }[] = [
  { dialect: "mysql", db: "dpilot_m5_check", schema: null },
  { dialect: "mysql", db: "it's a `db`", schema: null },
  { dialect: "postgres", db: "dpilot_m5_check", schema: "public" },
  { dialect: "postgres", db: "dpilot_m5_check", schema: 'Sales "EU"' },
];

const expectation = (kind: DefinitionKind, db: string, schema: string | null) => ({
  kind,
  db,
  schema,
  same: null,
  backslashEscapes: true,
  standardStrings: true,
});

describe("definition templates", () => {
  test("every template passes checkDefinition for its dialect and kind", () => {
    for (const { dialect, db, schema } of PLACES) {
      const kinds = templateKinds(dialect);
      expect(kinds.length).toBe(dialect === "mysql" ? 3 : 4);
      for (const kind of kinds) {
        const text = definitionTemplate(dialect, kind, db, schema);
        const checked = checkDefinition(text, dialect, expectation(kind, db, schema));
        expect(checked.kind).toBe(kind);
        // The server refuses OR REPLACE on a create, so a template never says it.
        expect(checked.orReplace).toBe(false);
        // Also under the stricter literal modes, since a template holds no backslashes.
        const strict = { ...expectation(kind, db, schema), backslashEscapes: false };
        expect(checkDefinition(text, dialect, { ...strict, standardStrings: false }).kind).toBe(
          kind,
        );
      }
    }
  });

  test("PostgreSQL templates are qualified with the open schema", () => {
    for (const kind of templateKinds("postgres")) {
      expect(definitionTemplate("postgres", kind, "dpilot_m5_check", "public")).toMatch(
        /^CREATE (MATERIALIZED )?(VIEW|FUNCTION|PROCEDURE) public\.new_/,
      );
      const awkward = definitionTemplate("postgres", kind, "dpilot_m5_check", 'Sales "EU"');
      expect(awkward).toContain('"Sales ""EU""".new_');
      // No schema open yet (the database menu): the server's default schema.
      expect(definitionTemplate("postgres", kind, "dpilot_m5_check", null)).toContain(
        " public.new_",
      );
      // Bind placeholders are refused, so parameters are named.
      expect(definitionTemplate("postgres", kind, "dpilot_m5_check", "public")).not.toMatch(
        /\$\d/,
      );
    }
  });

  test("MySQL routines use BEGIN … END and no DELIMITER", () => {
    for (const kind of ["procedure", "function"] as const) {
      const text = definitionTemplate("mysql", kind, "dpilot_m5_check", null);
      expect(text).toContain("BEGIN");
      expect(text.trimEnd()).toMatch(/END$/);
      expect(text).not.toMatch(/DELIMITER|\?/);
    }
  });

  test("MySQL has no materialized view template", () => {
    expect(() => definitionTemplate("mysql", "materialized_view", "d", null)).toThrow();
  });

  test("New procedure is offered on MySQL, MariaDB and PostgreSQL 11 or later", () => {
    const all: NewDefinitionKind[] = ["view", "procedure", "function"];
    expect(newDefinitionKinds("mysql", undefined)).toEqual(all);
    expect(newDefinitionKinds("mariadb", "10.11.8-MariaDB")).toEqual(all);
    expect(newDefinitionKinds("postgres", "17.2 (Debian 17.2-1.pgdg120+1)")).toEqual(all);
    expect(newDefinitionKinds("postgres", "11.0")).toEqual(all);
    expect(newDefinitionKinds("postgres", "10.23")).toEqual(["view", "function"]);
    expect(newDefinitionKinds("postgres", "9.6.24")).toEqual(["view", "function"]);
    // Until the server's version is known, procedures aren't offered on PostgreSQL.
    expect(newDefinitionKinds("postgres", undefined)).toEqual(["view", "function"]);
    expect(newDefinitionKinds("postgres", "devel")).toEqual(["view", "function"]);
  });
});
