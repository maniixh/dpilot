import {
  M5_LIMITS,
  type OverviewForeignKey,
  type OverviewTable,
  type SchemaOverview,
} from "@dpilot/shared";

export interface ErdNode {
  id: string;
  table: OverviewTable;
  /** A table in another schema (or database) that an FK points at; drawn faded, never expanded. */
  ghost: boolean;
  /** Neighbours not on the diagram, for the "+N" badge. */
  hiddenNeighbours: number;
  /** Columns listed before "+N more". */
  columnsShown: number;
}

export interface ErdEdge {
  id: string;
  from: string;
  to: string;
  /** Every column pair, as `from → to`. */
  label: string;
  /** The FK's own columns, where the edge leaves its table. */
  columns: string[];
  /** A self-reference, drawn as a loop. */
  self: boolean;
}

export interface ErdGraph {
  nodes: ErdNode[];
  edges: ErdEdge[];
}

export interface GraphOptions {
  showViews: boolean;
  /** The ids on the diagram in focus mode; null shows every table. */
  visible: ReadonlySet<string> | null;
}

/** `schema.table`, or `table` on MySQL. */
export function nodeId(schema: string | null, table: string): string {
  return schema === null ? table : `${schema}.${table}`;
}

const fromId = (key: OverviewForeignKey) => nodeId(key.schema, key.table);
const toId = (key: OverviewForeignKey) => nodeId(key.refSchema, key.refTable);

function tableIds(overview: SchemaOverview): Set<string> {
  return new Set(
    overview.tables
      .filter((table) => table.kind === "table")
      .map((table) => nodeId(table.schema, table.name)),
  );
}

const tableCount = (overview: SchemaOverview) =>
  overview.tables.filter((table) => table.kind === "table").length;

/** Large databases open empty, to be explored from one table outward. */
export function initialMode(overview: SchemaOverview): "all" | "focus" {
  return tableCount(overview) > M5_LIMITS.erdFocusAbove ? "focus" : "all";
}

/** Past this many tables the layout becomes unusable, so "Show all" is disabled. */
export function canShowAll(overview: SchemaOverview): boolean {
  return tableCount(overview) <= M5_LIMITS.erdShowAllMax;
}

/** Each table's neighbours: tables linked by an FK either way, never itself, never a ghost. */
function adjacency(overview: SchemaOverview): Map<string, Set<string>> {
  const tables = tableIds(overview);
  const links = new Map<string, Set<string>>([...tables].map((id) => [id, new Set<string>()]));
  for (const key of overview.foreignKeys) {
    const from = fromId(key);
    const to = toId(key);
    if (from === to || !tables.has(from) || !tables.has(to)) continue;
    links.get(from)?.add(to);
    links.get(to)?.add(from);
  }
  return links;
}

/** Tables of the overview linked to `id` by an FK either way; never itself, never a ghost. */
export function neighbours(overview: SchemaOverview, id: string): string[] {
  return [...(adjacency(overview).get(id) ?? [])];
}

/** The visible set plus `id` and its direct neighbours; the input is left alone. */
export function expand(
  visible: ReadonlySet<string>,
  overview: SchemaOverview,
  id: string,
): Set<string> {
  return new Set([...visible, id, ...neighbours(overview, id)]);
}

function ghostTable(schema: string | null, name: string): OverviewTable {
  return { schema, name, kind: "table", comment: "", columns: [], indexes: [] };
}

export function buildGraph(overview: SchemaOverview, options: GraphOptions): ErdGraph {
  const { showViews, visible } = options;
  const known = new Set(overview.tables.map((table) => nodeId(table.schema, table.name)));
  // Built once: focus mode counts every shown node's hidden neighbours.
  const links = visible === null ? null : adjacency(overview);
  const shownIds = new Set<string>();
  const nodes: ErdNode[] = [];
  for (const table of overview.tables) {
    const id = nodeId(table.schema, table.name);
    if (table.kind !== "table" && !showViews) continue;
    if (visible !== null && !visible.has(id)) continue;
    shownIds.add(id);
    nodes.push({
      id,
      table,
      ghost: false,
      hiddenNeighbours:
        visible === null || links === null
          ? 0
          : [...(links.get(id) ?? [])].filter((other) => !visible.has(other)).length,
      columnsShown: Math.min(table.columns.length, M5_LIMITS.nodeColumns),
    });
  }

  const ghosts = new Map<string, ErdNode>();
  const edges: ErdEdge[] = [];
  for (const key of overview.foreignKeys) {
    const from = fromId(key);
    const to = toId(key);
    if (!shownIds.has(from)) continue;
    if (known.has(to)) {
      if (!shownIds.has(to)) continue;
    } else if (!ghosts.has(to)) {
      const table = ghostTable(key.refSchema, key.refTable);
      ghosts.set(to, { id: to, table, ghost: true, hiddenNeighbours: 0, columnsShown: 0 });
    }
    edges.push({
      id: JSON.stringify([from, key.name]),
      from,
      to,
      label: key.columns
        .map((column, i) => `${column} → ${key.refColumns[i] ?? "?"}`)
        .join(", "),
      columns: key.columns,
      self: from === to,
    });
  }
  return { nodes: [...nodes, ...ghosts.values()], edges };
}

/** The node, its edges and the nodes at their other ends. */
export function highlight(
  graph: ErdGraph,
  id: string,
): { nodes: Set<string>; edges: Set<string> } {
  const nodes = new Set([id]);
  const edges = new Set<string>();
  for (const edge of graph.edges) {
    if (edge.from !== id && edge.to !== id) continue;
    edges.add(edge.id);
    nodes.add(edge.from);
    nodes.add(edge.to);
  }
  return { nodes, edges };
}

/** The `n` tables with the most FKs in or out (a self-reference counts once), then by id. */
export function mostConnected(overview: SchemaOverview, n: number): string[] {
  const tables = tableIds(overview);
  const links = new Map<string, number>([...tables].map((id) => [id, 0]));
  for (const key of overview.foreignKeys) {
    for (const end of new Set([fromId(key), toId(key)])) {
      const count = links.get(end);
      if (count !== undefined) links.set(end, count + 1);
    }
  }
  return [...links]
    .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, n)
    .map(([id]) => id);
}

/** The search box's match: the exact name, then the name in any case, then a part of it. */
export function findTable(
  tables: readonly OverviewTable[],
  query: string,
): OverviewTable | undefined {
  const wanted = query.trim();
  if (wanted === "") return undefined;
  const lower = wanted.toLowerCase();
  return (
    tables.find((table) => table.name === wanted) ??
    tables.find((table) => table.name.toLowerCase() === lower) ??
    tables.find((table) => table.name.toLowerCase().includes(lower))
  );
}
