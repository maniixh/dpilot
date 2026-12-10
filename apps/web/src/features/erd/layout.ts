import { z } from "zod";
import type { ErdGraph, ErdNode } from "./erd-model.ts";

/** Node metrics, shared with TableNode so ELK lays out the boxes React Flow draws. */
export const NODE = {
  header: 36,
  row: 22,
  bottom: 6,
  minWidth: 200,
  maxWidth: 400,
} as const;

/** IBM Plex Mono's advance is 0.6em: 7.2 px at 12 px (rows), 7.8 px at 13 px (header). */
const ROW_CHAR = 7.2;
const HEADER_CHAR = 7.8;

/** The rows a node lists: its shown columns, plus "+N more" when some are hidden. */
export function nodeRows(node: ErdNode, expanded: boolean): { columns: number; more: number } {
  if (node.ghost) return { columns: 0, more: 0 };
  const total = node.table.columns.length;
  const columns = expanded ? total : node.columnsShown;
  return { columns, more: total - columns };
}

export function nodeTitle(node: ErdNode): string {
  const { schema, name } = node.table;
  return node.ghost && schema !== null ? `${schema}.${name}` : name;
}

export function nodeSize(node: ErdNode, expanded: boolean): { width: number; height: number } {
  const { columns, more } = nodeRows(node, expanded);
  const shown = node.table.columns.slice(0, columns);
  const rowChars = Math.max(0, ...shown.map((column) => column.name.length + column.type.length));
  // The header holds the title, and the "+N" badge or the view's kind beside it.
  const headerWidth = nodeTitle(node).length * HEADER_CHAR + 72;
  const rowWidth = rowChars * ROW_CHAR + 64;
  const width = Math.min(NODE.maxWidth, Math.max(NODE.minWidth, Math.ceil(headerWidth), rowWidth));
  // A ghost has one line saying where it lives.
  const rows = node.ghost ? 1 : columns + (more > 0 ? 1 : 0);
  return { width: Math.ceil(width), height: NODE.header + rows * NODE.row + NODE.bottom };
}

export interface ElkInput {
  id: string;
  layoutOptions: Record<string, string>;
  children: { id: string; width: number; height: number }[];
  edges: { id: string; sources: string[]; targets: string[] }[];
}

export const LAYOUT_OPTIONS: Record<string, string> = {
  "elk.algorithm": "layered",
  "elk.direction": "RIGHT",
  "elk.edgeRouting": "ORTHOGONAL",
  "elk.spacing.nodeNode": "40",
  "elk.layered.spacing.nodeNodeBetweenLayers": "90",
  "elk.spacing.componentComponent": "60",
};

/** The ELK graph for the diagram: one box per node, sized as TableNode draws it. */
export function elkInput(graph: ErdGraph, expanded: ReadonlySet<string>): ElkInput {
  return {
    id: "root",
    layoutOptions: LAYOUT_OPTIONS,
    children: graph.nodes.map((node) => ({
      id: node.id,
      ...nodeSize(node, expanded.has(node.id)),
    })),
    edges: graph.edges.map((edge) => ({ id: edge.id, sources: [edge.from], targets: [edge.to] })),
  };
}

export const layoutReplySchema = z.union([
  z.object({
    id: z.number(),
    positions: z.array(z.tuple([z.string(), z.number(), z.number()])),
  }),
  z.object({ id: z.number(), error: z.string() }),
]);
export type LayoutReply = z.infer<typeof layoutReplySchema>;

export type Positions = Map<string, { x: number; y: number }>;

export interface Waiting {
  resolve: (positions: Positions) => void;
  reject: (error: Error) => void;
}

const replyIdSchema = z.object({ id: z.number() });

/**
 * Settles the layout a worker reply answers. A malformed reply still rejects its own request
 * when it carries an id, and every waiting request when it doesn't, so no promise hangs.
 */
export function settle(waiting: Map<number, Waiting>, data: unknown): void {
  const reply = layoutReplySchema.safeParse(data);
  if (!reply.success) {
    const id = replyIdSchema.safeParse(data);
    const ids = id.success ? [id.data.id] : [...waiting.keys()];
    for (const each of ids) {
      waiting.get(each)?.reject(new Error("The layout worker sent an unexpected reply."));
      waiting.delete(each);
    }
    return;
  }
  const request = waiting.get(reply.data.id);
  if (request === undefined) return;
  waiting.delete(reply.data.id);
  if ("error" in reply.data) {
    request.reject(new Error(reply.data.error));
    return;
  }
  request.resolve(new Map(reply.data.positions.map(([id, x, y]) => [id, { x, y }])));
}

// One worker is kept for the session and reused, so ELK is parsed once; it is never terminated.
let worker: Worker | null = null;
let nextId = 0;
const pending = new Map<number, Waiting>();

function layoutWorker(): Worker {
  if (worker !== null) return worker;
  const created = new Worker(new URL("./layout.worker.ts", import.meta.url), { type: "module" });
  created.onmessage = (event: MessageEvent<unknown>) => settle(pending, event.data);
  created.onerror = () => {
    for (const waiting of pending.values()) waiting.reject(new Error("The layout worker failed."));
    pending.clear();
    created.terminate();
    worker = null;
  };
  worker = created;
  return created;
}

/** Lays the diagram out with ELK (layered, left to right, orthogonal) in a web worker. */
export function layout(
  graph: ErdGraph,
  expanded: ReadonlySet<string> = new Set(),
): Promise<Positions> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    layoutWorker().postMessage({ id, graph: elkInput(graph, expanded) });
  });
}
