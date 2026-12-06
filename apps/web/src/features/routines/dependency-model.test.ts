import { describe, expect, test } from "bun:test";
import { dependencyLink } from "./dependency-model.ts";

describe("dependency links", () => {
  test("PostgreSQL entries stay in the database and name other schemas", () => {
    const place = { target: "s.pg", db: "shop", schema: "public" };
    expect(
      dependencyLink("postgres", place, {
        kind: "table",
        schema: "public",
        name: "orders",
        args: null,
      }),
    ).toEqual({
      label: "orders",
      kind: "Table",
      href: "/c/s.pg/db/shop/schema/public/table/orders",
    });
    expect(
      dependencyLink("postgres", place, {
        kind: "materialized_view",
        schema: "report",
        name: "a/b",
        args: null,
      }),
    ).toEqual({
      label: "report.a/b",
      kind: "Materialized view",
      href: "/c/s.pg/db/shop/schema/report/view/a%2Fb",
    });
    expect(
      dependencyLink("postgres", place, {
        kind: "function",
        schema: "public",
        name: "price",
        args: "integer, text",
      }),
    ).toEqual({
      label: "price(integer, text)",
      kind: "Function",
      href: "/c/s.pg/db/shop/schema/public/routine/function/price?args=integer%2C%20text",
    });
  });

  test("a MySQL entry's schema is another database", () => {
    const place = { target: "s.my", db: "shop", schema: null };
    expect(
      dependencyLink("mysql", place, { kind: "view", schema: null, name: "recent", args: null }),
    ).toEqual({ label: "recent", kind: "View", href: "/c/s.my/db/shop/view/recent" });
    expect(
      dependencyLink("mysql", place, { kind: "function", schema: "util", name: "f", args: null }),
    ).toEqual({ label: "util.f", kind: "Function", href: "/c/s.my/db/util/routine/function/f" });
  });
});
