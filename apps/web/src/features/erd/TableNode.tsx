import {
  BaseEdge,
  type Edge,
  EdgeLabelRenderer,
  type EdgeProps,
  getSmoothStepPath,
  Handle,
  type Node,
  type NodeProps,
  Position,
} from "@xyflow/react";
import { memo } from "react";
import type { ErdNode } from "./erd-model.ts";
import { NODE, nodeRows, nodeSize, nodeTitle } from "./layout.ts";

export interface TableNodeData extends Record<string, unknown> {
  node: ErdNode;
  expanded: boolean;
  /** Columns an FK leaves from; each gets a handle for its edges. */
  fkColumns: ReadonlySet<string>;
  dimmed: boolean;
  onShowColumns: (id: string) => void;
  onShowNeighbours: (id: string) => void;
}
export type TableFlowNode = Node<TableNodeData, "table">;

export interface FkEdgeData extends Record<string, unknown> {
  label: string;
  self: boolean;
  ghost: boolean;
  showLabel: boolean;
  lit: boolean;
  dimmed: boolean;
}
export type FkFlowEdge = Edge<FkEdgeData, "fk">;

/** Where an edge leaves a column row, or the header when the column isn't listed. */
export function columnHandle(column: string): string {
  return `c:${column}`;
}
export const HEADER_HANDLE = "out";
export const TARGET_HANDLE = "in";

const hidden = "!h-2 !w-2 !min-w-0 !border-0 !bg-transparent";

function KeyMark() {
  return (
    <svg viewBox="0 0 16 16" className="size-3 shrink-0" aria-label="Primary key" role="img">
      <circle cx="5" cy="8" r="3.25" fill="var(--color-flag)" stroke="currentColor" />
      <path d="M8.25 8H15M12.5 8v3M15 8v2.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

function headerClass(node: ErdNode): string {
  if (node.ghost) return "border-b border-dashed border-slate/50 bg-chart text-slate";
  if (node.table.kind === "table") return "bg-ink text-chart";
  return "border-b border-ink/30 bg-chart text-ink";
}

export const TableNode = memo(function TableNode({ id, data, selected }: NodeProps<TableFlowNode>) {
  const { node, expanded, fkColumns, dimmed } = data;
  const { columns, more } = nodeRows(node, expanded);
  const { width } = nodeSize(node, expanded);
  const shown = node.table.columns.slice(0, columns);
  const kind =
    node.table.kind === "view"
      ? "view"
      : node.table.kind === "materialized_view"
        ? "mat. view"
        : "";
  const place = node.table.schema === null ? "" : node.table.schema;
  const frame = node.ghost
    ? "border border-dashed border-slate/60 bg-white/60"
    : node.table.kind === "table"
      ? "border border-ink/40 bg-white"
      : "border border-dashed border-ink/50 bg-white";

  return (
    <div
      style={{ width }}
      className={`rounded-md font-mono text-xs text-ink shadow-sm transition-opacity ${frame} ${
        selected ? "outline-3 outline-flag" : ""
      } ${dimmed ? "opacity-25" : node.ghost ? "opacity-70" : ""}`}
    >
      <Handle
        type="target"
        id={TARGET_HANDLE}
        position={Position.Left}
        isConnectable={false}
        className={hidden}
        style={{ top: NODE.header / 2 }}
      />
      <Handle
        type="source"
        id={HEADER_HANDLE}
        position={Position.Right}
        isConnectable={false}
        className={hidden}
        style={{ top: NODE.header / 2 }}
      />
      <div
        style={{ height: NODE.header }}
        className={`flex items-center gap-2 rounded-t-md px-3 ${headerClass(node)}`}
      >
        <span className="min-w-0 flex-1 truncate text-[13px] font-semibold" title={nodeTitle(node)}>
          {nodeTitle(node)}
        </span>
        {kind !== "" && <span className="shrink-0 font-sans text-[11px] text-slate">{kind}</span>}
        {node.hiddenNeighbours > 0 && (
          <button
            type="button"
            title={`Show ${node.hiddenNeighbours} more linked ${
              node.hiddenNeighbours === 1 ? "table" : "tables"
            }`}
            onClick={(event) => {
              event.stopPropagation();
              data.onShowNeighbours(id);
            }}
            className="nodrag shrink-0 rounded-full bg-flag px-2 font-sans text-[11px] leading-5 font-semibold text-ink hover:bg-chart"
          >
            +{node.hiddenNeighbours}
          </button>
        )}
      </div>
      {node.ghost && (
        <div style={{ height: NODE.row }} className="flex items-center px-3 font-sans text-slate">
          {place === "" ? "Outside this diagram" : `In ${place}, not on this diagram`}
        </div>
      )}
      {shown.map((column) => {
        const fk = fkColumns.has(column.name);
        return (
          // The row is relative, so a column's handle sits at its own row's middle.
          <div
            key={column.name}
            style={{ height: NODE.row }}
            className="relative flex items-center gap-2 px-3"
            title={column.comment === "" ? undefined : column.comment}
          >
            <span className="flex w-7 shrink-0 items-center gap-0.5 text-slate">
              {column.pk !== null && <KeyMark />}
              {fk && (
                <span role="img" aria-label="Foreign key" className="leading-none">
                  →
                </span>
              )}
            </span>
            <span className={`min-w-0 truncate ${column.pk !== null ? "font-semibold" : ""}`}>
              {column.name}
            </span>
            <span className="ml-auto min-w-0 shrink truncate pl-2 text-slate">
              {column.type}
            </span>
            {fk && (
              <Handle
                type="source"
                id={columnHandle(column.name)}
                position={Position.Right}
                isConnectable={false}
                className={hidden}
              />
            )}
          </div>
        );
      })}
      {more > 0 && (
        <button
          type="button"
          style={{ height: NODE.row }}
          onClick={(event) => {
            event.stopPropagation();
            data.onShowColumns(id);
          }}
          className="nodrag flex w-full items-center px-3 font-sans text-slate hover:text-ink hover:underline"
        >
          +{more} more
        </button>
      )}
      <div style={{ height: NODE.bottom }} />
    </div>
  );
});

/** A loop out of the right side and back into the header from the left, above the node. */
function selfLoop(sx: number, sy: number, tx: number, ty: number): [string, number, number] {
  const top = ty - NODE.header / 2 - 18;
  const path = `M ${sx} ${sy} H ${sx + 24} V ${top} H ${tx - 24} V ${ty} H ${tx}`;
  return [path, (sx + tx) / 2, top];
}

export function FkEdge(props: EdgeProps<FkFlowEdge>) {
  const { id, data, markerEnd, sourceX, sourceY, targetX, targetY } = props;
  const [path, labelX, labelY] = data?.self
    ? selfLoop(sourceX, sourceY, targetX, targetY)
    : getSmoothStepPath({
        sourceX,
        sourceY,
        sourcePosition: props.sourcePosition,
        targetX,
        targetY,
        targetPosition: props.targetPosition,
        borderRadius: 6,
        offset: 18,
      });
  const stroke = data?.lit ? "var(--color-ink)" : "var(--color-slate)";
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        style={{
          stroke,
          strokeWidth: data?.lit ? 2 : 1.25,
          strokeDasharray: data?.ghost ? "5 4" : undefined,
          opacity: data?.dimmed ? 0.15 : 1,
        }}
      />
      {data?.showLabel && (
        <EdgeLabelRenderer>
          <div
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
            className="nodrag nopan pointer-events-none absolute rounded border border-ink/30 bg-white px-1.5 py-0.5 font-mono text-[11px] whitespace-nowrap text-ink shadow-sm"
          >
            {data.label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
