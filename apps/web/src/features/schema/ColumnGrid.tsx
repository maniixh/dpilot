import type { DraftColumn, SchemaOptions, TableDesign, TableDraft } from "@dpilot/shared";
import { useId } from "react";
import { cellInputClass } from "../../ui/form.tsx";
import {
  addColumn,
  type ColumnStatus,
  columnLock,
  columnStatus,
  type DefaultKind,
  moveColumn,
  newDraftColumn,
  removeColumn,
  renameColumn,
  setDefaultKind,
  togglePrimaryKey,
  updateColumn,
} from "./draft-model.ts";
import { describeExtras } from "./present.ts";

interface ColumnGridProps {
  draft: TableDraft;
  base: TableDesign | null;
  options: SchemaOptions;
  selected: number;
  onSelect: (index: number) => void;
  onEdit: (change: (draft: TableDraft) => TableDraft) => void;
}

const DEFAULT_KINDS: { value: DefaultKind; label: string }[] = [
  { value: "none", label: "No default" },
  { value: "null", label: "NULL" },
  { value: "literal", label: "Value" },
  { value: "expression", label: "Expression" },
];

const STATUS_STYLE: Record<ColumnStatus, string> = {
  new: "border-l-flag",
  changed: "border-l-flag",
  unchanged: "border-l-transparent",
};

const headerClass = "px-2 py-2 font-medium";
const rowButton =
  "rounded-sm px-2 py-1 text-sm font-medium text-slate underline-offset-4 hover:text-ink hover:underline disabled:cursor-not-allowed disabled:no-underline disabled:opacity-40";

export function ColumnGrid(props: ColumnGridProps) {
  const { draft, base, options, selected, onEdit } = props;
  const typeListId = useId();
  const canMove = options.features.columnPosition;
  const last = draft.columns.length - 1;

  return (
    <div className="flex flex-col gap-3">
      <datalist id={typeListId}>
        {options.types.map((type) => (
          <option key={type} value={type} />
        ))}
      </datalist>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[56rem] border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-rule text-slate">
              <th scope="col" className={headerClass}>
                Key
              </th>
              <th scope="col" className={headerClass}>
                Name
              </th>
              <th scope="col" className={headerClass}>
                Type
              </th>
              <th scope="col" className={headerClass}>
                Null
              </th>
              <th scope="col" className={headerClass}>
                Default
              </th>
              <th scope="col" className={headerClass}>
                Extra
              </th>
              <th scope="col" className={headerClass}>
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {draft.columns.map((column, index) => {
              const lock = base === null ? null : columnLock(base, column);
              const status = columnStatus(base, column);
              const inKey = draft.primaryKey?.columns.includes(column.name) === true;
              return (
                <ColumnRow
                  // biome-ignore lint/suspicious/noArrayIndexKey: columns have no stable id, and a rename must keep focus
                  key={index}
                  column={column}
                  lock={lock}
                  status={status}
                  inKey={inKey}
                  isSelected={index === selected}
                  typeListId={typeListId}
                  canMoveUp={canMove && index > 0 && lock === null}
                  canMoveDown={canMove && index < last && lock === null}
                  onSelect={() => props.onSelect(index)}
                  onChange={(patch) => onEdit((d) => updateColumn(d, index, patch))}
                  onRename={(name) => onEdit((d) => renameColumn(d, index, name))}
                  onToggleKey={() => onEdit((d) => togglePrimaryKey(d, column.name))}
                  onMove={(delta) => {
                    onEdit((d) => moveColumn(d, index, index + delta));
                    props.onSelect(index + delta);
                  }}
                  onRemove={() => {
                    onEdit((d) => removeColumn(d, index));
                    props.onSelect(Math.max(0, Math.min(selected, last - 1)));
                  }}
                />
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-baseline gap-4">
        <button
          type="button"
          onClick={() => {
            onEdit((d) => addColumn(d, newDraftColumn(uniqueName(d, "column"))));
            props.onSelect(draft.columns.length);
          }}
          className="rounded-md border border-ink/30 px-3 py-1.5 text-sm font-medium hover:border-ink hover:bg-white/50"
        >
          Add column
        </button>
        {!canMove && (
          <p className="text-sm text-slate">Postgres can't reorder columns; new ones go last.</p>
        )}
      </div>
    </div>
  );
}

function uniqueName(draft: TableDraft, stem: string): string {
  const used = new Set(draft.columns.map((column) => column.name));
  let n = 1;
  while (used.has(`${stem}_${n}`)) n += 1;
  return `${stem}_${n}`;
}

interface ColumnRowProps {
  column: DraftColumn;
  lock: string | null;
  status: ColumnStatus;
  inKey: boolean;
  isSelected: boolean;
  typeListId: string;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onSelect: () => void;
  onChange: (patch: Partial<DraftColumn>) => void;
  onRename: (name: string) => void;
  onToggleKey: () => void;
  onMove: (delta: number) => void;
  onRemove: () => void;
}

function ColumnRow(props: ColumnRowProps) {
  const { column, lock, status, isSelected } = props;
  const label = column.name === "" ? "new column" : column.name;
  const rowClass = `border-b border-rule border-l-2 ${STATUS_STYLE[status]} ${
    isSelected ? "bg-white/70" : ""
  }`;

  return (
    <>
      <tr className={rowClass}>
        <td className="px-2 py-1.5">
          <input
            type="checkbox"
            aria-label={`${label} is part of the primary key`}
            checked={props.inKey}
            disabled={lock !== null}
            onChange={props.onToggleKey}
          />
        </td>
        <td className="px-2 py-1.5">
          {lock === null ? (
            <input
              aria-label={`Name of ${label}`}
              value={column.name}
              spellCheck={false}
              onFocus={props.onSelect}
              onChange={(event) => props.onRename(event.target.value)}
              className={cellInputClass}
            />
          ) : (
            <span className="font-mono font-semibold">{column.name}</span>
          )}
          {status !== "unchanged" && (
            <span className="sr-only"> ({status === "new" ? "new" : "changed"})</span>
          )}
        </td>
        <td className="px-2 py-1.5">
          {lock === null ? (
            <input
              aria-label={`Type of ${label}`}
              list={props.typeListId}
              value={column.type}
              spellCheck={false}
              onFocus={props.onSelect}
              onChange={(event) => props.onChange({ type: event.target.value })}
              className={cellInputClass}
            />
          ) : (
            <span className="font-mono">{column.type}</span>
          )}
        </td>
        <td className="px-2 py-1.5">
          <input
            type="checkbox"
            aria-label={`${label} allows NULL`}
            checked={column.nullable}
            disabled={lock !== null}
            onChange={(event) => props.onChange({ nullable: event.target.checked })}
          />
        </td>
        <td className="px-2 py-1.5">
          {lock === null ? (
            <DefaultCell label={label} column={column} onChange={props.onChange} />
          ) : (
            <span className="font-mono text-slate">{defaultText(column)}</span>
          )}
        </td>
        <td className="px-2 py-1.5 text-slate">{describeExtras(column).join(", ") || "—"}</td>
        <td className="px-2 py-1.5 whitespace-nowrap">
          <button
            type="button"
            aria-label={`Move ${label} up`}
            disabled={!props.canMoveUp}
            onClick={() => props.onMove(-1)}
            className={rowButton}
          >
            ↑
          </button>
          <button
            type="button"
            aria-label={`Move ${label} down`}
            disabled={!props.canMoveDown}
            onClick={() => props.onMove(1)}
            className={rowButton}
          >
            ↓
          </button>
          <button
            type="button"
            aria-pressed={isSelected}
            aria-label={`Details of ${label}`}
            onClick={props.onSelect}
            className={`${rowButton} ${isSelected ? "text-ink underline" : ""}`}
          >
            Details
          </button>
          <button
            type="button"
            aria-label={`Remove ${label}`}
            onClick={props.onRemove}
            className={`${rowButton} hover:text-down`}
          >
            Remove
          </button>
        </td>
      </tr>
      {lock !== null && (
        <tr className={`border-b border-rule border-l-2 border-l-transparent`}>
          <td />
          <td colSpan={6} className="px-2 pb-2 text-sm text-slate">
            Can't be edited: {lock}
          </td>
        </tr>
      )}
    </>
  );
}

function defaultText(column: DraftColumn): string {
  const value = column.default;
  switch (value.kind) {
    case "none":
      return "—";
    case "null":
      return "NULL";
    case "literal":
      return `'${value.text}'`;
    case "expression":
      return value.sql;
  }
}

function DefaultCell(props: {
  label: string;
  column: DraftColumn;
  onChange: (patch: Partial<DraftColumn>) => void;
}) {
  const value = props.column.default;
  const text = value.kind === "literal" ? value.text : value.kind === "expression" ? value.sql : "";
  const hasText = value.kind === "literal" || value.kind === "expression";
  return (
    <div className="flex gap-1">
      <select
        aria-label={`Default kind of ${props.label}`}
        value={value.kind}
        onChange={(event) =>
          props.onChange({ default: setDefaultKind(value, event.target.value as DefaultKind) })
        }
        className={`${cellInputClass} w-auto min-w-[7.5rem]`}
      >
        {DEFAULT_KINDS.map((kind) => (
          <option key={kind.value} value={kind.value}>
            {kind.label}
          </option>
        ))}
      </select>
      {hasText && (
        <input
          aria-label={`Default ${value.kind === "literal" ? "value" : "expression"} of ${props.label}`}
          value={text}
          spellCheck={false}
          onChange={(event) =>
            props.onChange({
              default:
                value.kind === "literal"
                  ? { kind: "literal", text: event.target.value }
                  : { kind: "expression", sql: event.target.value },
            })
          }
          className={cellInputClass}
        />
      )}
    </div>
  );
}
