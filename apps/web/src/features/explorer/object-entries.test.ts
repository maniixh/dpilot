import { describe, expect, test } from "bun:test";
import type { ObjectGroups } from "@dpilot/shared";
import { OBJECT_GROUPS, objectEntries } from "./object-entries.ts";

const groups: ObjectGroups = {
  tables: ["orders"],
  views: [
    { name: "recent", materialized: false },
    { name: "totals", materialized: true },
  ],
  procedures: [{ name: "archive", args: null, trigger: false }],
  functions: [
    { name: "price", args: "integer", trigger: false },
    { name: "price", args: "integer, text", trigger: false },
  ],
};

describe("object entries", () => {
  test("lists every group in order with its label", () => {
    expect(OBJECT_GROUPS.map((group) => group.label)).toEqual([
      "Tables",
      "Views",
      "Procedures",
      "Functions",
    ]);
  });

  test("links tables, views and routines to their own screens", () => {
    const place = { target: "s.app", db: "shop", schema: "public" };
    expect(objectEntries(groups, "tables", place)).toEqual([
      {
        key: "orders",
        name: "orders",
        label: "orders",
        args: null,
        materialized: false,
        trigger: false,
        href: "/c/s.app/db/shop/schema/public/table/orders",
      },
    ]);
    const views = objectEntries(groups, "views", place);
    expect(views.map((entry) => [entry.href, entry.materialized])).toEqual([
      ["/c/s.app/db/shop/schema/public/view/recent", false],
      ["/c/s.app/db/shop/schema/public/view/totals", true],
    ]);
    expect(objectEntries(groups, "functions", place)).toEqual([
      {
        key: "price(integer)",
        name: "price",
        label: "price(integer)",
        args: "integer",
        materialized: false,
        trigger: false,
        href: "/c/s.app/db/shop/schema/public/routine/function/price?args=integer",
      },
      {
        key: "price(integer, text)",
        name: "price",
        label: "price(integer, text)",
        args: "integer, text",
        materialized: false,
        trigger: false,
        href: "/c/s.app/db/shop/schema/public/routine/function/price?args=integer%2C%20text",
      },
    ]);
    expect(objectEntries(groups, "procedures", { ...place, schema: null })).toEqual([
      {
        key: "archive",
        name: "archive",
        label: "archive",
        args: null,
        materialized: false,
        trigger: false,
        href: "/c/s.app/db/shop/routine/procedure/archive",
      },
    ]);
  });

  test("marks trigger functions, which the menus leave alone", () => {
    const withTrigger = { ...groups, functions: [{ name: "touch", args: "", trigger: true }] };
    const place = { target: "s.app", db: "shop", schema: "public" };
    expect(objectEntries(withTrigger, "functions", place).map((entry) => entry.trigger)).toEqual([
      true,
    ]);
  });
});
