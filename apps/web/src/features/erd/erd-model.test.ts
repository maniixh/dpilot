import { describe, expect, test } from "bun:test";
import type {
  OverviewColumn,
  OverviewForeignKey,
  OverviewTable,
  SchemaOverview,
} from "@dpilot/shared";
import {
  buildGraph,
  canShowAll,
  expand,
  findTable,
  highlight,
  initialMode,
  mostConnected,
  neighbours,
} from "./erd-model.ts";

const ALL = { showViews: false, visible: null };

function col(name: string, pk: number | null = null): OverviewColumn {
  return { name, type: "integer", nullable: pk === null, default: null, comment: "", pk };
}

function table(
  name: string,
  extra: Partial<OverviewTable> = {},
  schema: string | null = "public",
): OverviewTable {
  return {
    schema,
    name,
    kind: "table",
    comment: "",
    columns: [col("id", 1)],
    indexes: [],
    ...extra,
  };
}

function fk(
  from: string,
  to: string,
  extra: Partial<OverviewForeignKey> = {},
  schema: string | null = "public",
): OverviewForeignKey {
  return {
    name: `${from}_${to}_fk`,
    schema,
    table: from,
    columns: [`${to}_id`],
    refSchema: schema,
    refTable: to,
    refColumns: ["id"],
    onDelete: "no_action",
    onUpdate: "no_action",
    ...extra,
  };
}

function overview(
  tables: OverviewTable[],
  foreignKeys: OverviewForeignKey[],
  schema: string | null = "public",
): SchemaOverview {
  return { db: "app", schema, serverVersion: "17", tables, foreignKeys, version: "v1" };
}

/** customers <- orders <- items -> products; orders also points at customers again. */
const shop = overview(
  [table("customers"), table("orders"), table("items"), table("products"), table("notes")],
  [
    fk("orders", "customers"),
    fk("orders", "customers", { name: "orders_billing_fk", columns: ["billing_id"] }),
    fk("items", "orders"),
    fk("items", "products"),
  ],
);

describe("erd model", () => {
  test("draws one edge per FK", () => {
    const graph = buildGraph(shop, ALL);
    expect(graph.nodes.map((node) => node.id)).toEqual([
      "public.customers",
      "public.orders",
      "public.items",
      "public.products",
      "public.notes",
    ]);
    expect(graph.edges.map((edge) => [edge.from, edge.to])).toEqual([
      ["public.orders", "public.customers"],
      ["public.orders", "public.customers"],
      ["public.items", "public.orders"],
      ["public.items", "public.products"],
    ]);
    expect(new Set(graph.edges.map((edge) => edge.id)).size).toBe(4);
    expect(graph.edges.every((edge) => !edge.self)).toBe(true);
  });

  test("labels a composite FK with every column pair", () => {
    const composite = overview(
      [table("lines"), table("orders")],
      [
        fk("lines", "orders", {
          columns: ["order_id", "region"],
          refColumns: ["id", "region"],
        }),
      ],
    );
    const [edge] = buildGraph(composite, ALL).edges;
    expect(edge?.label).toBe("order_id → id, region → region");
    expect(edge?.columns).toEqual(["order_id", "region"]);
  });

  test("draws a self-reference as a loop", () => {
    const tree = overview(
      [table("staff")],
      [fk("staff", "staff", { columns: ["manager_id"], refColumns: ["id"] })],
    );
    const graph = buildGraph(tree, ALL);
    expect(graph.nodes).toHaveLength(1);
    expect(graph.edges).toEqual([
      {
        id: expect.any(String),
        from: "public.staff",
        to: "public.staff",
        label: "manager_id → id",
        columns: ["manager_id"],
        self: true,
      },
    ]);
    expect(neighbours(tree, "public.staff")).toEqual([]);
    expect(graph.nodes[0]?.hiddenNeighbours).toBe(0);
  });

  test("adds a ghost node for a cross-schema FK", () => {
    const cross = overview(
      [table("orders"), table("items")],
      [
        fk("orders", "accounts", { refSchema: "billing" }),
        fk("items", "accounts", { refSchema: "billing", name: "items_account_fk" }),
        fk("items", "orders"),
      ],
    );
    const graph = buildGraph(cross, ALL);
    const ghosts = graph.nodes.filter((node) => node.ghost);
    expect(ghosts.map((node) => node.id)).toEqual(["billing.accounts"]);
    expect(ghosts[0]).toMatchObject({
      table: { schema: "billing", name: "accounts" },
      hiddenNeighbours: 0,
      columnsShown: 0,
    });
    expect(graph.edges.filter((edge) => edge.to === "billing.accounts")).toHaveLength(2);
    // A ghost is never expanded, so it isn't a neighbour to add.
    expect(neighbours(cross, "public.orders")).toEqual(["public.items"]);
    expect(mostConnected(cross, 5)).not.toContain("billing.accounts");
  });

  test("opens in focus mode above 80 tables and disables show all above 400", () => {
    const sized = (count: number) =>
      overview(
        Array.from({ length: count }, (_, i) => table(`t${i}`)),
        [],
      );
    const withViews = (count: number) =>
      overview(
        [
          ...sized(count).tables,
          ...Array.from({ length: 50 }, (_, i) => table(`v${i}`, { kind: "view" })),
        ],
        [],
      );
    expect(initialMode(sized(80))).toBe("all");
    expect(initialMode(withViews(80))).toBe("all");
    expect(initialMode(sized(81))).toBe("focus");
    expect(canShowAll(sized(400))).toBe(true);
    expect(canShowAll(withViews(400))).toBe(true);
    expect(canShowAll(sized(401))).toBe(false);
  });

  test("expand adds only direct neighbours", () => {
    const start = expand(new Set(), shop, "public.orders");
    expect([...start].sort()).toEqual(["public.customers", "public.items", "public.orders"]);
    const next = expand(start, shop, "public.items");
    expect([...next].sort()).toEqual([
      "public.customers",
      "public.items",
      "public.orders",
      "public.products",
    ]);
    // The input set is left alone.
    expect(start.size).toBe(3);
  });

  test("hiddenNeighbours counts the rest", () => {
    const visible = new Set(["public.orders", "public.items"]);
    const graph = buildGraph(shop, { showViews: false, visible });
    expect(graph.nodes.map((node) => [node.id, node.hiddenNeighbours])).toEqual([
      ["public.orders", 1],
      ["public.items", 1],
    ]);
    // Only edges between shown nodes are drawn.
    expect(graph.edges.map((edge) => [edge.from, edge.to])).toEqual([
      ["public.items", "public.orders"],
    ]);
    expect(buildGraph(shop, ALL).nodes.every((node) => node.hiddenNeighbours === 0)).toBe(true);
  });

  test("caps shown columns at 30", () => {
    const columns = Array.from({ length: 45 }, (_, i) => col(`c${i}`));
    const wide = overview([table("wide", { columns }), table("narrow")], []);
    const graph = buildGraph(wide, ALL);
    expect(graph.nodes.map((node) => node.columnsShown)).toEqual([30, 1]);
  });

  test("views are hidden unless showViews", () => {
    const withView = overview(
      [
        table("orders"),
        table("recent", { kind: "view" }),
        table("totals", { kind: "materialized_view" }),
      ],
      [],
    );
    expect(buildGraph(withView, ALL).nodes.map((node) => node.id)).toEqual(["public.orders"]);
    expect(
      buildGraph(withView, { showViews: true, visible: null }).nodes.map((node) => node.id),
    ).toEqual(["public.orders", "public.recent", "public.totals"]);
  });

  test("uses the bare table name on MySQL", () => {
    const mysql = overview(
      [table("orders", {}, null), table("customers", {}, null)],
      [
        fk("orders", "customers", {}, null),
        fk("orders", "users", { refSchema: "auth", name: "orders_user_fk" }, null),
      ],
      null,
    );
    const graph = buildGraph(mysql, ALL);
    expect(graph.nodes.map((node) => [node.id, node.ghost])).toEqual([
      ["orders", false],
      ["customers", false],
      ["auth.users", true],
    ]);
  });

  test("highlight takes the table, its edges and its direct neighbours", () => {
    const graph = buildGraph(shop, ALL);
    const lit = highlight(graph, "public.orders");
    expect([...lit.nodes].sort()).toEqual(["public.customers", "public.items", "public.orders"]);
    expect(lit.edges.size).toBe(3);
    expect(highlight(graph, "public.notes")).toEqual({
      nodes: new Set(["public.notes"]),
      edges: new Set(),
    });
  });

  test("mostConnected ranks tables by FK links, then by name", () => {
    expect(mostConnected(shop, 3)).toEqual(["public.orders", "public.customers", "public.items"]);
    expect(mostConnected(shop, 10)).toHaveLength(5);
  });

  test("findTable prefers an exact name, then any case, then a part of the name", () => {
    const tables = [table("Orders"), table("orders"), table("order_items"), table("customers")];
    expect(findTable(tables, "orders")?.name).toBe("orders");
    expect(findTable(tables, "ORDERS")?.name).toBe("Orders");
    expect(findTable(tables, "item")?.name).toBe("order_items");
    expect(findTable(tables, "  customers ")?.name).toBe("customers");
    expect(findTable(tables, "nothing")).toBeUndefined();
    expect(findTable(tables, "  ")).toBeUndefined();
  });
});
