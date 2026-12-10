import { describe, expect, test } from "bun:test";
import type { RoutineDetails, RoutineParam } from "@dpilot/shared";
import {
  draftKey,
  initialDraft,
  inputKind,
  type MemoryStorage,
  recallDraft,
  refreshStatement,
  rememberDraft,
  runnableStatement,
  runRequest,
  setValue,
  validateDraft,
} from "./run-model.ts";

function param(
  name: string | null,
  type: string,
  extra: Partial<RoutineParam> = {},
): RoutineParam {
  return { name, mode: "in", type, default: null, ...extra };
}

function details(params: RoutineParam[], extra: Partial<RoutineDetails> = {}): RoutineDetails {
  return {
    ref: { schema: "public", kind: "function", name: "with_tax", args: "" },
    params,
    returns: "numeric",
    returnsSet: false,
    returnColumns: null,
    language: "sql",
    security: "invoker",
    deterministic: null,
    volatility: "immutable",
    dataAccess: null,
    comment: "",
    owner: "postgres",
    definition: null,
    definitionNote: null,
    trigger: false,
    managedTrigger: false,
    version: "v1",
    ...extra,
  };
}

const mysqlProc = details(
  [param("min_total", "decimal(10,2)"), param("found", "int", { mode: "out" })],
  { ref: { schema: null, kind: "procedure", name: "big_orders", args: null } },
);

function memoryStorage(): MemoryStorage {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      items.set(key, value);
    },
  };
}

describe("run model", () => {
  test(
    "inputKind maps int, numeric, bool, date, timestamp with time zone, text and unknown",
    () => {
      expect(inputKind("int")).toBe("number");
      expect(inputKind("integer")).toBe("number");
      expect(inputKind("bigint unsigned")).toBe("number");
      expect(inputKind("numeric")).toBe("number");
      expect(inputKind("decimal(10,2)")).toBe("number");
      expect(inputKind("double precision")).toBe("number");
      expect(inputKind("bool")).toBe("boolean");
      expect(inputKind("boolean")).toBe("boolean");
      expect(inputKind("date")).toBe("date");
      expect(inputKind("timestamp with time zone")).toBe("datetime");
      expect(inputKind("datetime(6)")).toBe("datetime");
      expect(inputKind("text")).toBe("long-text");
      expect(inputKind("longtext")).toBe("long-text");
      expect(inputKind("jsonb")).toBe("long-text");
      expect(inputKind("character varying(20)")).toBe("text");
      expect(inputKind("interval")).toBe("text");
      expect(inputKind("integer[]")).toBe("text");
      expect(inputKind("public.mood")).toBe("text");
    },
  );

  test(
    "initial draft uses default for PostgreSQL parameters with defaults and empty text elsewhere",
    () => {
      const pg = details([
        param("amount", "numeric"),
        param("total", "numeric", { mode: "out" }),
        param("rate", "numeric", { default: "21" }),
      ]);
      expect(initialDraft(pg)).toEqual({
        values: [{ kind: "value", text: "" }, { kind: "default" }],
      });
      expect(initialDraft(mysqlProc)).toEqual({ values: [{ kind: "value", text: "" }] });

      const edited = setValue(initialDraft(pg), 0, { kind: "null" });
      expect(edited.values).toEqual([{ kind: "null" }, { kind: "default" }]);
      // A remembered draft only applies while it still fits the routine.
      expect(initialDraft(pg, edited)).toEqual(edited);
      expect(initialDraft(pg, { values: [{ kind: "null" }] })).toEqual(initialDraft(pg));
    },
  );

  test("validateDraft refuses default on MySQL and over-64 KB values", () => {
    expect(validateDraft(mysqlProc, { values: [{ kind: "value", text: "10.5" }] })).toBeNull();
    expect(validateDraft(mysqlProc, { values: [{ kind: "default" }] })).toBe(
      "min_total has no default value. Enter a value or choose NULL.",
    );
    const big = "x".repeat(65_537);
    const textParam = details([param("note", "text")]);
    expect(validateDraft(textParam, { values: [{ kind: "value", text: big }] })).toBe(
      "The value for note is over 64 KB. Shorten it.",
    );
    expect(validateDraft(mysqlProc, { values: [{ kind: "value", text: "ten" }] })).toBe(
      "Enter a number for min_total.",
    );
    expect(validateDraft(mysqlProc, { values: [{ kind: "value", text: "" }] })).toBe(
      "Enter a number for min_total, or choose NULL.",
    );
    expect(validateDraft(mysqlProc, { values: [] })).toBe(
      "The form is out of date. Reload the routine and try again.",
    );
    const unnamedAfterDefault = details([
      param("rate", "numeric", { default: "21" }),
      param(null, "numeric", { default: "1" }),
    ]);
    expect(
      validateDraft(unnamedAfterDefault, {
        values: [{ kind: "default" }, { kind: "value", text: "2" }],
      }),
    ).toBe("Parameter 2 has no name, so it can't follow a parameter left at its default.");
  });

  test("remembered drafts survive a remount and are keyed per routine", () => {
    const storage = memoryStorage();
    const ref = { schema: "public", kind: "function" as const, name: "with_tax", args: "integer" };
    const key = draftKey("c.1", "shop", ref);
    const other = draftKey("c.1", "shop", { ...ref, args: "numeric, numeric" });
    expect(key).not.toBe(other);
    expect(draftKey("c.2", "shop", ref)).not.toBe(key);

    const draft = { values: [{ kind: "value" as const, text: "42" }] };
    rememberDraft(key, draft, storage);
    // A remount reads the same storage afresh.
    expect(recallDraft(key, storage)).toEqual(draft);
    expect(recallDraft(other, storage)).toBeNull();

    storage.setItem(other, '{"values":[{"kind":"sql","text":"x"}]}');
    expect(recallDraft(other, storage)).toBeNull();
    storage.setItem(other, "not json");
    expect(recallDraft(other, storage)).toBeNull();
  });

  test("validateDraft wants a date input's value as YYYY-MM-DD", () => {
    const dated = details([param("since", "date")]);
    expect(validateDraft(dated, { values: [{ kind: "value", text: "2026-01-31" }] })).toBeNull();
    expect(validateDraft(dated, { values: [{ kind: "value", text: "31/01/2026" }] })).toBe(
      "Enter a date for since as YYYY-MM-DD.",
    );
  });

  test("runs only the statement shown, once it matches the form", () => {
    const draft = { values: [{ kind: "value" as const, text: "10" }] };
    const shown = {
      draft,
      settled: draft,
      statements: ["SET @a = 1", "CALL p(@a)"],
      placeholder: false,
      fetching: false,
      failed: false,
    };
    expect(runnableStatement(mysqlProc, shown)).toEqual({
      sql: "SET @a = 1;\nCALL p(@a)",
      statements: ["SET @a = 1", "CALL p(@a)"],
    });
    // The form changed and the preview hasn't caught up.
    const edited = { values: [{ kind: "value" as const, text: "11" }] };
    expect(runnableStatement(mysqlProc, { ...shown, draft: edited })).toBeNull();
    expect(runnableStatement(mysqlProc, { ...shown, statements: undefined })).toBeNull();
    expect(runnableStatement(mysqlProc, { ...shown, placeholder: true })).toBeNull();
    expect(runnableStatement(mysqlProc, { ...shown, fetching: true })).toBeNull();
    expect(runnableStatement(mysqlProc, { ...shown, failed: true })).toBeNull();
    const bad = { values: [{ kind: "value" as const, text: "ten" }] };
    expect(runnableStatement(mysqlProc, { ...shown, draft: bad, settled: bad })).toBeNull();
  });

  test("a run sends the statements shown with the values they were built from", () => {
    const draft = { values: [{ kind: "value" as const, text: "10" }] };
    const shown = {
      draft,
      settled: draft,
      statements: ["SET @a = 1", "CALL p(@a)"],
      placeholder: false,
      fetching: false,
      failed: false,
    };
    const ids = { runId: "r", tab: "t" };
    // The server rebuilds these and answers 409 stale_design if the routine changed since.
    expect(runRequest(mysqlProc, shown, 500, ids)).toEqual({
      routine: mysqlProc.ref,
      values: draft.values,
      statements: ["SET @a = 1", "CALL p(@a)"],
      maxRows: 500,
      runId: "r",
      tab: "t",
    });
    expect(runRequest(mysqlProc, { ...shown, fetching: true }, 500, ids)).toBeNull();
  });

  test("refreshStatement quotes the view and adds CONCURRENTLY when asked", () => {
    expect(refreshStatement({ schema: "public", table: 'daily "totals"' }, false)).toBe(
      'REFRESH MATERIALIZED VIEW "public"."daily ""totals"""',
    );
    expect(refreshStatement({ schema: null, table: "t" }, true)).toBe(
      'REFRESH MATERIALIZED VIEW CONCURRENTLY "t"',
    );
  });
});
