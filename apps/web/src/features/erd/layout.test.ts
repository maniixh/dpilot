import { describe, expect, test } from "bun:test";
import type { OverviewColumn, OverviewTable, SchemaOverview } from "@dpilot/shared";
import { buildGraph } from "./erd-model.ts";
import { elkInput, NODE, nodeSize, type Positions, settle, type Waiting } from "./layout.ts";

function col(name: string, type = "integer"): OverviewColumn {
  return { name, type, nullable: false, default: null, comment: "", pk: null };
}

function table(name: string, columns: OverviewColumn[]): OverviewTable {
  return { schema: "public", name, kind: "table", comment: "", columns, indexes: [] };
}

const many = Array.from({ length: 35 }, (_, i) => col(`c${i}`));
const overview: SchemaOverview = {
  db: "app",
  schema: "public",
  serverVersion: "17",
  tables: [table("wide", many), table("small", [col("id"), col("wide_id")])],
  foreignKeys: [
    {
      name: "small_wide_fk",
      schema: "public",
      table: "small",
      columns: ["wide_id"],
      refSchema: "public",
      refTable: "wide",
      refColumns: ["c0"],
      onDelete: "no_action",
      onUpdate: "no_action",
    },
    {
      name: "small_other_fk",
      schema: "public",
      table: "small",
      columns: ["id"],
      refSchema: "billing",
      refTable: "accounts",
      refColumns: ["id"],
      onDelete: "no_action",
      onUpdate: "no_action",
    },
  ],
  version: "v1",
};

describe("diagram layout input", () => {
  const graph = buildGraph(overview, { showViews: false, visible: null });
  const node = (id: string) => {
    const found = graph.nodes.find((each) => each.id === id);
    if (found === undefined) throw new Error(id);
    return found;
  };

  test("sizes nodes by their rows: 30 columns and '+N more' until expanded", () => {
    const rows = (height: number) => (height - NODE.header - NODE.bottom) / NODE.row;
    expect(rows(nodeSize(node("public.wide"), false).height)).toBe(31);
    expect(rows(nodeSize(node("public.wide"), true).height)).toBe(35);
    expect(rows(nodeSize(node("public.small"), false).height)).toBe(2);
    // A ghost has one line under its header.
    expect(rows(nodeSize(node("billing.accounts"), false).height)).toBe(1);
  });

  test("keeps widths between the minimum and maximum", () => {
    expect(nodeSize(node("public.small"), false).width).toBe(NODE.minWidth);
    const long = buildGraph(
      { ...overview, tables: [table("t", [col("x".repeat(200), "text")])], foreignKeys: [] },
      { showViews: false, visible: null },
    );
    const [only] = long.nodes;
    if (only === undefined) throw new Error("no node");
    expect(nodeSize(only, false).width).toBe(NODE.maxWidth);
  });

  test("asks ELK for a layered, left-to-right, orthogonal layout of every node and edge", () => {
    const input = elkInput(graph, new Set(["public.wide"]));
    expect(input.layoutOptions).toMatchObject({
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.edgeRouting": "ORTHOGONAL",
    });
    expect(input.children.map((child) => child.id)).toEqual([
      "public.wide",
      "public.small",
      "billing.accounts",
    ]);
    expect(input.children[0]?.height).toBe(nodeSize(node("public.wide"), true).height);
    expect(input.edges.map((edge) => [edge.sources, edge.targets])).toEqual([
      [["public.small"], ["public.wide"]],
      [["public.small"], ["billing.accounts"]],
    ]);
  });

  test("settle answers the request a reply names, and never leaves one hanging", () => {
    const outcomes: string[] = [];
    const waiting = new Map<number, Waiting>();
    const track = (id: number) =>
      waiting.set(id, {
        resolve: (positions: Positions) => outcomes.push(`${id}:${positions.get("a")?.x}`),
        reject: (error: Error) => outcomes.push(`${id}!${error.message}`),
      });
    for (const id of [1, 2, 3, 4]) track(id);
    settle(waiting, { id: 1, positions: [["a", 5, 6]] });
    settle(waiting, { id: 2, error: "boom" });
    // Malformed, but with an id: only that request fails.
    settle(waiting, { id: 3, positions: "nope" });
    expect(outcomes).toEqual([
      "1:5",
      "2!boom",
      "3!The layout worker sent an unexpected reply.",
    ]);
    expect([...waiting.keys()]).toEqual([4]);
    // Malformed with no id: everything waiting fails.
    settle(waiting, "garbage");
    expect(outcomes.at(-1)).toBe("4!The layout worker sent an unexpected reply.");
    expect(waiting.size).toBe(0);
  });
});
