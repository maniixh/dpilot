import { expect, test } from "bun:test";
import { MAX_SCRIPT_BYTES } from "./query.ts";
import {
  definitionOpRequestSchema,
  M5_LIMITS,
  routineLabel,
  routineRunRequestSchema,
  routineValueSchema,
} from "./routines.ts";

const base = {
  op: "create",
  kind: "view",
  schema: null,
  name: null,
  args: null,
  text: "CREATE VIEW v AS SELECT 1",
  version: null,
  confirmed: false,
} as const;

test("definition op requires text for create and replace and refuses it for drop", () => {
  const parse = (value: object) => definitionOpRequestSchema.safeParse({ ...base, ...value });
  expect(parse({}).success).toBe(true);
  expect(parse({ text: null }).success).toBe(false);
  expect(parse({ name: "v" }).success).toBe(false);

  const replace = { op: "replace", name: "v", version: "abc" };
  expect(parse(replace).success).toBe(true);
  expect(parse({ ...replace, text: null }).success).toBe(false);
  expect(parse({ ...replace, name: null }).success).toBe(false);
  expect(parse({ ...replace, version: null }).success).toBe(false);

  const drop = { op: "drop", name: "v", text: null };
  expect(parse(drop).success).toBe(true);
  expect(parse({ ...drop, text: "DROP VIEW v" }).success).toBe(false);
  expect(parse({ ...drop, name: null }).success).toBe(false);
});

test("values over 64 KB are rejected", () => {
  expect(routineValueSchema.safeParse({ kind: "value", text: "a".repeat(65_536) }).success).toBe(
    true,
  );
  expect(routineValueSchema.safeParse({ kind: "value", text: "a".repeat(65_537) }).success).toBe(
    false,
  );
  // Multi-byte text counts bytes, not characters.
  const wide = "é".repeat(32_769);
  expect(routineValueSchema.safeParse({ kind: "value", text: wide }).success).toBe(false);

  const request = {
    routine: { schema: null, kind: "function", name: "f", args: null },
    values: [{ kind: "null" }],
    runId: crypto.randomUUID(),
    tab: crypto.randomUUID(),
    maxRows: 1000,
    statements: ["SELECT f(NULL)"],
  };
  expect(routineRunRequestSchema.safeParse(request).success).toBe(true);
  const many = Array.from({ length: M5_LIMITS.params + 1 }, () => ({ kind: "default" }));
  expect(routineRunRequestSchema.safeParse({ ...request, values: many }).success).toBe(false);
});

test("a run carries the statements shown, within bounds", () => {
  const request = {
    routine: { schema: null, kind: "procedure", name: "p", args: null },
    values: [],
    runId: crypto.randomUUID(),
    tab: crypto.randomUUID(),
    maxRows: 1000,
    statements: ["CALL p()"],
  };
  const parse = (value: object) => routineRunRequestSchema.safeParse({ ...request, ...value });
  expect(parse({}).success).toBe(true);
  const { statements: _, ...without } = request;
  expect(routineRunRequestSchema.safeParse(without).success).toBe(false);
  expect(parse({ statements: [] }).success).toBe(false);
  const most = Array.from({ length: M5_LIMITS.params + 2 }, () => "SELECT 1");
  expect(parse({ statements: most }).success).toBe(true);
  expect(parse({ statements: [...most, "SELECT 1"] }).success).toBe(false);
  expect<number>(M5_LIMITS.runBytes).toBe(MAX_SCRIPT_BYTES);
  // Every value doubled by quoting still fits; anything past the script cap doesn't.
  expect(parse({ statements: ["x".repeat(MAX_SCRIPT_BYTES)] }).success).toBe(true);
  expect(parse({ statements: ["x".repeat(MAX_SCRIPT_BYTES), "y"] }).success).toBe(false);
});

test("routineLabel shows arguments only when present", () => {
  expect(routineLabel({ name: "tax", args: null })).toBe("tax");
  expect(routineLabel({ name: "tax", args: "amount numeric" })).toBe("tax(amount numeric)");
  expect(routineLabel({ name: "now2", args: "" })).toBe("now2()");
});
