import { describe, expect, test } from "bun:test";
import { isLeaving } from "./leave-guard.ts";

describe("isLeaving", () => {
  const here = "/c/c.1/db/shop/table/orders";

  test("never blocks while there is nothing unsaved", () => {
    expect(isLeaving(false, here, "/c/c.1/db/shop")).toBe(false);
  });

  test("a different page blocks", () => {
    expect(isLeaving(true, here, "/c/c.1/db/shop")).toBe(true);
    expect(isLeaving(true, here, "/c/c.1/db/shop/table/items")).toBe(true);
  });

  test("the same page with another tab or query does not", () => {
    expect(isLeaving(true, here, `${here}?tab=structure`)).toBe(false);
    expect(isLeaving(true, `${here}/`, here)).toBe(false);
  });
});
