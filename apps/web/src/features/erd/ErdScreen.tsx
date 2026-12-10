import "@xyflow/react/dist/style.css";
import type { SchemaOverview } from "@dpilot/shared";
import {
  Background,
  Controls,
  type EdgeTypes,
  getNodesBounds,
  MarkerType,
  MiniMap,
  type NodeTypes,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  ViewportPortal,
} from "@xyflow/react";
import { toPng, toSvg } from "html-to-image";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { useOverview } from "../../api/definitions.ts";
import { buttonClass } from "../../ui/button.ts";
import { inputClass } from "../../ui/form.tsx";
import { databaseHref, tableHref, viewHref } from "../explorer/paths.ts";
import { ErrorLine, useTarget } from "../explorer/ServerOverview.tsx";
import {
  buildGraph,
  canShowAll,
  type ErdNode,
  expand,
  findTable,
  highlight,
  initialMode,
  mostConnected,
  nodeId,
} from "./erd-model.ts";
import { exportFileName, exportFrame, pngPixelRatio, STAMP_HEIGHT, stampText } from "./export.ts";
import { layout, nodeSize, type Positions } from "./layout.ts";
import {
  columnHandle,
  FkEdge,
  type FkFlowEdge,
  HEADER_HANDLE,
  TARGET_HANDLE,
  type TableFlowNode,
  TableNode,
  type TableNodeData,
} from "./TableNode.tsx";

interface ErdScreenProps {
  target: string;
  db: string;
  schema: string | null;
}

const nodeTypes: NodeTypes = { table: TableNode };
const edgeTypes: EdgeTypes = { fk: FkEdge };

const NO_COLUMNS: ReadonlySet<string> = new Set();

/** How many of the most connected tables focus mode offers to start from. */
const START_CHOICES = 12;

export function ErdScreen({ target, db, schema }: ErdScreenProps) {
  const state = useTarget(target);
  const summary = state.status === "found" ? state.summary : undefined;
  const query = useOverview(target, db, schema);
  // The diagram keeps the overview it opened with; a newer version is offered, not swapped in.
  const [opened, setOpened] = useState<SchemaOverview | null>(null);
  useEffect(() => {
    if (opened === null && query.data !== undefined) setOpened(query.data);
  }, [opened, query.data]);
  const overview = opened ?? query.data;
  const changed =
    overview !== undefined && query.data !== undefined && query.data.version !== overview.version;
  const where = schema === null ? db : `${db} · ${schema}`;
  const server = summary === undefined ? "" : ` on ${summary.label}`;

  return (
    <div className="flex flex-col gap-5">
      <header>
        <Link href={databaseHref(target, db)} className={buttonClass.quiet}>
          Back to {db}
        </Link>
        <h1 className="mt-3 text-2xl font-semibold tracking-tight">Diagram</h1>
        <p className="mt-1 font-mono text-slate break-all">{`${where}${server}`}</p>
      </header>
      {changed && (
        <p
          role="status"
          className="flex flex-wrap items-baseline gap-x-3 border-l-2 border-flag pl-4"
        >
          <span>The schema changed since this diagram opened.</span>
          <button
            type="button"
            onClick={() => setOpened(query.data ?? null)}
            className="underline underline-offset-2"
          >
            Reload the diagram
          </button>
        </p>
      )}
      {overview === undefined ? (
        query.isPending ? (
          <p className="text-slate">Loading…</p>
        ) : (
          <ErrorLine error={query.error} onRetry={() => void query.refetch()} />
        )
      ) : (
        <ReactFlowProvider key={overview.version}>
          <Diagram target={target} db={db} schema={schema} overview={overview} />
        </ReactFlowProvider>
      )}
    </div>
  );
}

interface DiagramProps extends ErdScreenProps {
  overview: SchemaOverview;
}

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

function download(url: string, name: string) {
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
}

function Diagram({ target, db, schema, overview }: DiagramProps) {
  const [, navigate] = useLocation();
  const flow = useReactFlow<TableFlowNode, FkFlowEdge>();
  const canvas = useRef<HTMLDivElement>(null);

  const [visible, setVisible] = useState<ReadonlySet<string> | null>(() =>
    initialMode(overview) === "focus" ? new Set() : null,
  );
  const [showViews, setShowViews] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  const [hoveredEdge, setHoveredEdge] = useState<string | null>(null);
  const [relayouts, setRelayouts] = useState(0);
  const [laying, setLaying] = useState(false);
  const [layoutError, setLayoutError] = useState<string | null>(null);
  const [positions, setPositions] = useState<Positions | null>(null);
  const [stamp, setStamp] = useState<{ x: number; y: number; text: string } | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [searchMiss, setSearchMiss] = useState<string | null>(null);
  // After the next layout, centre on this table instead of fitting the whole diagram.
  const centreOn = useRef<string | null>(null);

  const graph = useMemo(
    () => buildGraph(overview, { showViews, visible }),
    [overview, showViews, visible],
  );
  const byId = useMemo(() => new Map(graph.nodes.map((node) => [node.id, node])), [graph]);
  const tables = useMemo(
    () => overview.tables.filter((table) => table.kind === "table" || showViews),
    [overview, showViews],
  );
  const tableCount = overview.tables.filter((table) => table.kind === "table").length;
  const shownTables = graph.nodes.filter(
    (node) => !node.ghost && node.table.kind === "table",
  ).length;

  const [nodes, setNodes, onNodesChange] = useNodesState<TableFlowNode>([]);

  const centre = useCallback(
    (node: ErdNode, at: { x: number; y: number }) => {
      const size = nodeSize(node, expanded.has(node.id));
      const zoom = Math.max(flow.getZoom(), 0.9);
      void flow.setCenter(at.x + size.width / 2, at.y + Math.min(size.height, 400) / 2, {
        zoom,
        duration: 300,
      });
    },
    [flow, expanded],
  );

  const showNeighbours = useCallback(
    (id: string) =>
      setVisible((current) => (current === null ? null : expand(current, overview, id))),
    [overview],
  );
  const showColumns = useCallback(
    (id: string) => setExpanded((current) => new Set([...current, id])),
    [],
  );

  // Lay out whenever the diagram's nodes or sizes change, or on "Re-layout". The callbacks it
  // uses are stable or follow from graph and expanded.
  // biome-ignore lint/correctness/useExhaustiveDependencies: relayouts reruns it
  useEffect(() => {
    let live = true;
    setLaying(true);
    setLayoutError(null);
    layout(graph, expanded)
      .then((laidOut) => {
        if (!live) return;
        setPositions(laidOut);
        setNodes(
          graph.nodes.map((node) => ({
            id: node.id,
            type: "table",
            position: laidOut.get(node.id) ?? { x: 0, y: 0 },
            data: {
              node,
              expanded: false,
              fkColumns: new Set(),
              dimmed: false,
              onShowColumns: showColumns,
              onShowNeighbours: showNeighbours,
            },
          })),
        );
        const focus = centreOn.current;
        centreOn.current = null;
        const focusNode = focus === null ? undefined : graph.nodes.find((n) => n.id === focus);
        const at = focus === null ? undefined : laidOut.get(focus);
        void nextFrame().then(() => {
          if (!live) return;
          if (focusNode !== undefined && at !== undefined) centre(focusNode, at);
          else void flow.fitView({ padding: 0.08, duration: 200, maxZoom: 1 });
        });
      })
      .catch((error: unknown) => {
        if (live) setLayoutError(error instanceof Error ? error.message : "The layout failed.");
      })
      .finally(() => {
        if (live) setLaying(false);
      });
    return () => {
      live = false;
    };
  }, [graph, expanded, relayouts]);

  // An export draws the plain diagram: no selection outline and no dimming.
  const exporting = stamp !== null;
  const lit = useMemo(
    () =>
      exporting || selected === null || !byId.has(selected) ? null : highlight(graph, selected),
    [graph, byId, selected, exporting],
  );

  const fkColumns = useMemo(() => {
    const columns = new Map<string, Set<string>>();
    for (const edge of graph.edges) {
      const set = columns.get(edge.from) ?? new Set<string>();
      for (const column of edge.columns) set.add(column);
      columns.set(edge.from, set);
    }
    return columns;
  }, [graph]);

  // Each node's data, reused while its inputs are unchanged so dragging doesn't redraw every
  // table (TableNode is memoised on its props).
  const dataCache = useRef(new Map<string, TableNodeData>());
  const nodeData = useMemo(() => {
    const next = new Map<string, TableNodeData>();
    for (const node of graph.nodes) {
      const data: TableNodeData = {
        node,
        expanded: expanded.has(node.id),
        fkColumns: fkColumns.get(node.id) ?? NO_COLUMNS,
        dimmed: lit !== null && !lit.nodes.has(node.id),
        onShowColumns: showColumns,
        onShowNeighbours: showNeighbours,
      };
      const before = dataCache.current.get(node.id);
      const same =
        before !== undefined &&
        before.node === data.node &&
        before.expanded === data.expanded &&
        before.fkColumns === data.fkColumns &&
        before.dimmed === data.dimmed &&
        before.onShowColumns === data.onShowColumns &&
        before.onShowNeighbours === data.onShowNeighbours;
      next.set(node.id, same ? before : data);
    }
    dataCache.current = next;
    return next;
  }, [graph, expanded, fkColumns, lit, showColumns, showNeighbours]);

  // Positions come from the layout and dragging; everything else is drawn from the graph.
  const shownNodes = useMemo(
    () =>
      nodes.flatMap((flowNode): TableFlowNode[] => {
        const data = nodeData.get(flowNode.id);
        if (data === undefined) return [];
        return [{ ...flowNode, selected: flowNode.id === selected && !exporting, data }];
      }),
    [nodes, nodeData, selected, exporting],
  );

  const shownEdges = useMemo((): FkFlowEdge[] => {
    const placed = new Set(nodes.map((node) => node.id));
    return graph.edges
      .filter((edge) => placed.has(edge.from) && placed.has(edge.to))
      .map((edge) => {
        const from = byId.get(edge.from);
        const to = byId.get(edge.to);
        const rows = from === undefined ? 0 : expanded.has(from.id) ? Infinity : from.columnsShown;
        const listed = from?.table.columns.findIndex((column) => column.name === edge.columns[0]);
        const onEdge = lit !== null && lit.edges.has(edge.id);
        return {
          id: edge.id,
          type: "fk",
          source: edge.from,
          target: edge.to,
          sourceHandle:
            listed !== undefined && listed >= 0 && listed < rows && edge.columns[0] !== undefined
              ? columnHandle(edge.columns[0])
              : HEADER_HANDLE,
          targetHandle: TARGET_HANDLE,
          markerEnd: {
            type: MarkerType.ArrowClosed,
            width: 16,
            height: 16,
            color: onEdge ? "#1b2b3f" : "#5b6b7f",
          },
          zIndex: onEdge || edge.id === hoveredEdge ? 1 : 0,
          data: {
            label: edge.label,
            self: edge.self,
            ghost: to?.ghost === true,
            showLabel: !exporting && (edge.id === hoveredEdge || edge.id === selectedEdge),
            lit: onEdge || (!exporting && edge.id === selectedEdge),
            dimmed: lit !== null && !onEdge,
          },
        };
      });
  }, [graph, nodes, byId, expanded, lit, hoveredEdge, selectedEdge, exporting]);

  function go(id: string) {
    setSelected(id);
    setSelectedEdge(null);
    const node = byId.get(id);
    const at = positions?.get(id);
    if (visible !== null && !visible.has(id)) {
      centreOn.current = id;
      setVisible(expand(visible, overview, id));
    } else if (node !== undefined && at !== undefined) {
      centre(node, at);
    }
  }

  function onSearch(event: FormEvent) {
    event.preventDefault();
    const wanted = search.trim();
    const match = findTable(tables, wanted);
    if (match === undefined) {
      setSearchMiss(wanted === "" ? null : `No table matches "${wanted}".`);
      return;
    }
    setSearchMiss(null);
    setSearch(match.name);
    go(nodeId(match.schema, match.name));
  }

  function open(node: ErdNode) {
    const { schema: tableSchema, name, kind } = node.table;
    if (node.ghost) {
      // A MySQL ghost lives in another database; a PostgreSQL one in another schema.
      if (tableSchema === null) return;
      navigate(
        overview.schema === null
          ? tableHref(target, tableSchema, null, name)
          : tableHref(target, db, tableSchema, name),
      );
      return;
    }
    navigate(
      kind === "table"
        ? tableHref(target, db, tableSchema, name)
        : viewHref(target, db, tableSchema, name),
    );
  }

  const bounds = shownNodes.length === 0 ? null : getNodesBounds(shownNodes);
  const frame = bounds === null ? null : exportFrame(bounds);
  const pngRatio = frame === null ? 2 : pngPixelRatio(frame.width, frame.height);

  async function exportImage(kind: "png" | "svg") {
    const viewport = canvas.current?.querySelector<HTMLElement>(".react-flow__viewport");
    if (viewport == null || bounds === null || frame === null) return;
    setExportError(null);
    setStamp({
      x: bounds.x,
      y: bounds.y + bounds.height + STAMP_HEIGHT / 2 - 8,
      text: stampText(db, schema, new Date()),
    });
    try {
      await nextFrame();
      await nextFrame();
      const options = {
        backgroundColor: "#ffffff",
        width: frame.width,
        height: frame.height,
        style: {
          width: `${frame.width}px`,
          height: `${frame.height}px`,
          transform: frame.transform,
        },
      };
      const url =
        kind === "png"
          ? await toPng(viewport, { ...options, pixelRatio: pngRatio })
          : await toSvg(viewport, options);
      download(url, exportFileName(db, schema, kind));
    } catch (error) {
      const reason = error instanceof Error ? ` ${error.message}` : "";
      setExportError(`Dpilot couldn't export the diagram.${reason} Try SVG, or fewer tables.`);
    } finally {
      setStamp(null);
    }
  }

  const selectedNode = selected === null ? undefined : byId.get(selected);
  const focusable =
    selectedNode !== undefined && !selectedNode.ghost && selectedNode.table.kind === "table";
  const empty = visible !== null && visible.size === 0;
  const showAllLabel = `Show all (${tableCount} ${tableCount === 1 ? "table" : "tables"})`;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <form onSubmit={onSearch} className="flex items-center gap-2">
          <div className="w-56">
            <input
              type="search"
              aria-label="Find a table"
              placeholder="Find a table"
              list="erd-tables"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              className={`${inputClass} font-mono text-sm`}
            />
          </div>
          <datalist id="erd-tables">
            {tables.map((table) => (
              <option key={nodeId(table.schema, table.name)} value={table.name} />
            ))}
          </datalist>
          <button type="submit" className={buttonClass.secondary}>
            Find
          </button>
        </form>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={showViews}
            onChange={(event) => setShowViews(event.target.checked)}
          />
          Show views
        </label>
        <span className="h-6 border-l border-rule" aria-hidden />
        <button
          type="button"
          disabled={!focusable}
          title={focusable ? undefined : "Select a table first"}
          onClick={() => {
            if (selected === null) return;
            centreOn.current = selected;
            setVisible(expand(new Set(), overview, selected));
          }}
          className={`${buttonClass.secondary} text-sm`}
        >
          Focus on selection
        </button>
        <button
          type="button"
          disabled={visible === null || !canShowAll(overview)}
          title={canShowAll(overview) ? undefined : "Over 400 tables are too many to lay out"}
          onClick={() => setVisible(null)}
          className={`${buttonClass.secondary} text-sm`}
        >
          {showAllLabel}
        </button>
        <button
          type="button"
          disabled={laying || graph.nodes.length === 0}
          onClick={() => setRelayouts((count) => count + 1)}
          className={`${buttonClass.secondary} text-sm`}
        >
          Re-layout
        </button>
        <span className="h-6 border-l border-rule" aria-hidden />
        <button
          type="button"
          disabled={frame === null || stamp !== null}
          onClick={() => void exportImage("png")}
          className={`${buttonClass.secondary} text-sm`}
        >
          {pngRatio < 1 ? "Export PNG (large diagram, SVG recommended)" : "Export PNG"}
        </button>
        <button
          type="button"
          disabled={frame === null || stamp !== null}
          onClick={() => void exportImage("svg")}
          className={`${buttonClass.secondary} text-sm`}
        >
          Export SVG
        </button>
      </div>
      <p className="text-sm text-slate" aria-live="polite">
        {visible === null
          ? `${tableCount} ${tableCount === 1 ? "table" : "tables"}`
          : `Showing ${shownTables} of ${tableCount} tables`}
        {laying ? " · Laying out…" : ""}
        {" · Click a table to highlight its links, double-click to open it."}
      </p>
      {searchMiss !== null && (
        <p role="alert" className="border-l-2 border-down pl-4">
          {searchMiss}
        </p>
      )}
      {layoutError !== null && (
        <p role="alert" className="border-l-2 border-down pl-4">
          Dpilot couldn't lay out the diagram: {layoutError}
        </p>
      )}
      {exportError !== null && (
        <p role="alert" className="border-l-2 border-down pl-4">
          {exportError}
        </p>
      )}
      <div
        ref={canvas}
        className="relative h-[calc(100dvh-17rem)] min-h-[28rem] overflow-hidden rounded-md border border-rule bg-white"
      >
        <ReactFlow<TableFlowNode, FkFlowEdge>
          nodes={shownNodes}
          edges={shownEdges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onNodeClick={(_, node) => {
            setSelected(node.id);
            setSelectedEdge(null);
          }}
          onNodeDoubleClick={(_, node) => {
            const found = byId.get(node.id);
            if (found !== undefined) open(found);
          }}
          onEdgeClick={(_, edge) => setSelectedEdge(edge.id)}
          onEdgeMouseEnter={(_, edge) => setHoveredEdge(edge.id)}
          onEdgeMouseLeave={() => setHoveredEdge(null)}
          onPaneClick={() => {
            setSelected(null);
            setSelectedEdge(null);
          }}
          nodesConnectable={false}
          edgesReconnectable={false}
          deleteKeyCode={null}
          zoomOnDoubleClick={false}
          minZoom={0.05}
          maxZoom={2}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={24} color="#c9d4df" />
          <Controls showInteractive={false} />
          <MiniMap
            pannable
            zoomable
            nodeColor={(node) => (byId.get(node.id)?.ghost ? "#c9d4df" : "#1b2b3f")}
            maskColor="rgba(234, 240, 245, 0.7)"
          />
          {stamp !== null && (
            <ViewportPortal>
              <div
                style={{ transform: `translate(${stamp.x}px, ${stamp.y}px)` }}
                className="absolute font-mono text-xs whitespace-nowrap text-slate"
              >
                {stamp.text}
              </div>
            </ViewportPortal>
          )}
        </ReactFlow>
        {empty && (
          <FocusStart
            overview={overview}
            tableCount={tableCount}
            onPick={(id) => {
              setSelected(id);
              centreOn.current = id;
              setVisible(expand(new Set(), overview, id));
            }}
            onShowAll={canShowAll(overview) ? () => setVisible(null) : null}
          />
        )}
        {!empty && graph.nodes.length === 0 && !laying && (
          <p className="absolute inset-x-0 top-1/3 text-center text-slate">
            {showViews ? "No tables or views here." : "No tables here."}
          </p>
        )}
      </div>
    </div>
  );
}

function FocusStart({
  overview,
  tableCount,
  onPick,
  onShowAll,
}: {
  overview: SchemaOverview;
  tableCount: number;
  onPick: (id: string) => void;
  onShowAll: (() => void) | null;
}) {
  const start = mostConnected(overview, START_CHOICES);
  const names = new Map(
    overview.tables.map((table) => [nodeId(table.schema, table.name), table.name]),
  );
  return (
    <div className="absolute inset-0 overflow-y-auto bg-white/85 p-8">
      <div className="mx-auto max-w-xl">
        <h2 className="text-lg font-semibold">Pick a table to start from</h2>
        <p className="mt-2 text-slate">
          {`This database has ${tableCount} tables, so the diagram starts with one table and its `}
          neighbours. Find any table above, or start from one of the most connected:
        </p>
        <ul className="mt-4 grid gap-1 sm:grid-cols-2">
          {start.map((id) => (
            <li key={id}>
              <button
                type="button"
                onClick={() => onPick(id)}
                className="w-full truncate rounded px-2 py-1 text-left font-mono text-sm hover:bg-chart"
              >
                {names.get(id) ?? id}
              </button>
            </li>
          ))}
        </ul>
        {onShowAll === null ? (
          <p className="mt-4 text-sm text-slate">
            Over 400 tables are too many to lay out at once, so "Show all" is off here.
          </p>
        ) : (
          <button type="button" onClick={onShowAll} className={`${buttonClass.secondary} mt-4`}>
            Show all {tableCount} tables
          </button>
        )}
      </div>
    </div>
  );
}
