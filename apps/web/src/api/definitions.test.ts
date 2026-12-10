import { expect, test } from "bun:test";
import { definitionKeys, droppedObjectKey } from "./definitions.ts";

test("a drop forgets the dropped object's details and nothing else", () => {
  const drop = {
    op: "drop",
    kind: "function",
    schema: "public",
    name: "price",
    args: "integer",
    text: null,
    version: null,
    confirmed: true,
  } as const;
  const routine = (name: string, kind: "function" | "procedure", args: string | null) =>
    definitionKeys.routine("c.1", "shop", { schema: "public", kind, name, args });
  const forget = droppedObjectKey("c.1", "shop", drop);
  expect(forget(routine("price", "function", "integer"))).toBe(true);
  // A link without args, or with the path's schema left out, names it too.
  expect(forget(routine("price", "function", null))).toBe(true);
  expect(
    forget(definitionKeys.routine("c.1", "shop", { ...drop, kind: "function", schema: null })),
  ).toBe(true);
  expect(forget(routine("price", "function", "bigint"))).toBe(false);
  expect(forget(routine("price", "procedure", "integer"))).toBe(false);
  expect(forget(routine("cost", "function", "integer"))).toBe(false);
  expect(forget(definitionKeys.routine("c.2", "shop", { ...drop, kind: "function" }))).toBe(false);

  const dropView = { ...drop, kind: "view", name: "totals", args: null } as const;
  const view = droppedObjectKey("c.1", "shop", dropView);
  const viewKey = (table: string) =>
    definitionKeys.view("c.1", "shop", { schema: "public", table });
  expect(view(viewKey("totals"))).toBe(true);
  expect(view(viewKey("other"))).toBe(false);
  expect(view(routine("totals", "function", null))).toBe(false);

  // Anything but a drop forgets nothing.
  const replace = droppedObjectKey("c.1", "shop", { ...drop, op: "replace", text: "x" });
  expect(replace(routine("price", "function", "integer"))).toBe(false);
});
