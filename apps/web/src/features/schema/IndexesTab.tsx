import type { Dialect, DraftIndex, TableDesign, TableDraft } from "@dpilot/shared";
import { Link } from "wouter";
import { cellInputClass } from "../../ui/form.tsx";
import { tableHref } from "../explorer/paths.ts";
import { DesignerGate } from "./DesignerGate.tsx";
import { addIndex, indexStatus, removeIndex, rowKeys, updateIndex } from "./draft-model.ts";
import {
  addButtonClass,
  CARD_STATUS_STYLE,
  removeButtonClass,
  STATUS_LABEL,
} from "./editor-styles.ts";
import { IndexFields } from "./IndexFields.tsx";
import { lockOf, newDraftIndex } from "./key-model.ts";
import { describeIndexPart } from "./present.ts";
import type { TableDesigner } from "./use-table-designer.ts";

interface IndexesTabProps {
  designer: TableDesigner;
  target: string;
  db: string;
  dialect: Dialect;
  /** A read-only connection shows the indexes without any way to edit them. */
  readOnly: boolean;
}

export function IndexesTab({ designer, target, db, dialect, readOnly }: IndexesTabProps) {
  return (
    <DesignerGate designer={designer} target={target} db={db}>
      {({ base, draft, options }) => (
        <fieldset disabled={readOnly} className="min-w-0 border-0 p-0">
          <IndexList
            base={base}
            draft={draft}
            dialect={dialect}
            options={options}
            target={target}
            db={db}
            onEdit={designer.edit}
          />
        </fieldset>
      )}
    </DesignerGate>
  );
}

interface IndexListProps {
  base: TableDesign;
  draft: TableDraft;
  dialect: Dialect;
  options: Parameters<typeof IndexFields>[0]["options"];
  target: string;
  db: string;
  onEdit: (change: (draft: TableDraft) => TableDraft) => void;
}

function IndexList({ base, draft, dialect, options, target, db, onEdit }: IndexListProps) {
  const keys = rowKeys(draft.indexes);
  const firstColumn = draft.columns.find((column) => column.name !== "")?.name;
  const key = draft.primaryKey;

  return (
    <section aria-labelledby="indexes-heading" className="flex flex-col gap-4">
      <h2 id="indexes-heading" className="border-b border-rule pb-2 text-lg font-semibold">
        Indexes
      </h2>
      {key !== null && (
        <p className="text-sm text-slate">
          Primary key: <span className="font-mono">{key.columns.join(", ")}</span>. Change it on the{" "}
          <Link
            href={tableHref(target, db, draft.ref.schema, base.ref.table, "structure")}
            className="underline underline-offset-4"
          >
            Structure tab
          </Link>
          .
        </p>
      )}
      {draft.indexes.length === 0 && (
        <p className="text-slate">
          No indexes yet. An index makes lookups and sorts on its columns faster.
        </p>
      )}
      <ul className="flex flex-col gap-4">
        {draft.indexes.map((index, position) => (
          <IndexCard
            key={keys[position]}
            index={index}
            status={indexStatus(base, index)}
            lock={lockOf(base.indexes, index.originalName, "This index can't be edited.")}
            draft={draft}
            dialect={dialect}
            options={options}
            onChange={(change) =>
              onEdit((d) => updateIndex(d, position, change(d.indexes[position] ?? index)))
            }
            onRemove={() => onEdit((d) => removeIndex(d, position))}
          />
        ))}
      </ul>
      <div>
        <button
          type="button"
          disabled={firstColumn === undefined}
          onClick={() =>
            firstColumn !== undefined && onEdit((d) => addIndex(d, newDraftIndex(d, firstColumn)))
          }
          className={addButtonClass}
        >
          Add index
        </button>
      </div>
    </section>
  );
}

interface IndexCardProps {
  index: DraftIndex;
  status: keyof typeof STATUS_LABEL;
  lock: string | null;
  draft: TableDraft;
  dialect: Dialect;
  options: IndexListProps["options"];
  onChange: (change: (index: DraftIndex) => DraftIndex) => void;
  onRemove: () => void;
}

function IndexCard({
  index,
  status,
  lock,
  draft,
  dialect,
  options,
  onChange,
  onRemove,
}: IndexCardProps) {
  const badge = STATUS_LABEL[status];
  return (
    <li
      className={`flex flex-col gap-3 border border-l-2 border-rule bg-white/40 p-4 ${CARD_STATUS_STYLE[status]}`}
    >
      <div className="flex flex-wrap items-center gap-3">
        {lock === null ? (
          <input
            aria-label={`Name of index ${index.name || "new"}`}
            value={index.name}
            spellCheck={false}
            onChange={(event) => onChange((i) => ({ ...i, name: event.target.value }))}
            className={`${cellInputClass} max-w-xs flex-1`}
          />
        ) : (
          <p className="font-mono font-semibold">{index.name}</p>
        )}
        {badge !== null && <span className="text-sm font-medium text-flag">{badge}</span>}
        <button
          type="button"
          aria-label={`Remove index ${index.name || "new"}`}
          onClick={onRemove}
          className={`${removeButtonClass} ml-auto`}
        >
          Remove
        </button>
      </div>
      {lock === null ? (
        <IndexFields
          index={index}
          draft={draft}
          dialect={dialect}
          options={options}
          onChange={onChange}
        />
      ) : (
        <>
          <p className="font-mono text-sm">
            {`${index.unique ? "unique " : ""}${index.method} (`}
            {index.parts.map(describeIndexPart).join(", ")})
            {index.predicate !== null && ` where ${index.predicate}`}
          </p>
          <p className="text-sm text-slate">Can't be edited: {lock} It can still be removed.</p>
        </>
      )}
      {lock === null && index.predicate !== null && (
        <p className="font-mono text-sm text-slate">where {index.predicate}</p>
      )}
    </li>
  );
}
