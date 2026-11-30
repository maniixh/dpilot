import type {
  Dialect,
  DraftForeignKey,
  IncomingForeignKey,
  TableDesign,
  TableDraft,
} from "@dpilot/shared";
import { Link } from "wouter";
import { useSchemas } from "../../api/explorer.ts";
import { cellInputClass } from "../../ui/form.tsx";
import { tableHref } from "../explorer/paths.ts";
import { DesignerGate } from "./DesignerGate.tsx";
import {
  addForeignKey,
  foreignKeyStatus,
  removeForeignKey,
  rowKeys,
  updateForeignKey,
} from "./draft-model.ts";
import {
  addButtonClass,
  CARD_STATUS_STYLE,
  removeButtonClass,
  STATUS_LABEL,
} from "./editor-styles.ts";
import { FkFields } from "./FkFields.tsx";
import { lockOf, newDraftForeignKey } from "./key-model.ts";
import { describeAction } from "./present.ts";
import type { TableDesigner } from "./use-table-designer.ts";

interface ForeignKeysTabProps {
  designer: TableDesigner;
  target: string;
  db: string;
  dialect: Dialect;
  /** A read-only connection shows the foreign keys without any way to edit them. */
  readOnly: boolean;
}

export function ForeignKeysTab({ designer, target, db, dialect, readOnly }: ForeignKeysTabProps) {
  const schemas = useSchemas(target, db, dialect === "postgres");
  const schemaNames = dialect === "postgres" ? (schemas.data ?? []).map((s) => s.name) : null;
  return (
    <DesignerGate designer={designer} target={target} db={db}>
      {({ base, draft }) => (
        <div className="flex flex-col gap-8">
          <fieldset disabled={readOnly} className="min-w-0 border-0 p-0">
            <ForeignKeyList
              base={base}
              draft={draft}
              dialect={dialect}
              target={target}
              db={db}
              schemas={schemaNames}
              onEdit={designer.edit}
            />
          </fieldset>
          <ReferencedBy
            incoming={base.incomingForeignKeys}
            target={target}
            db={db}
            dialect={dialect}
          />
        </div>
      )}
    </DesignerGate>
  );
}

interface ForeignKeyListProps {
  base: TableDesign;
  draft: TableDraft;
  dialect: Dialect;
  target: string;
  db: string;
  schemas: readonly string[] | null;
  onEdit: (change: (draft: TableDraft) => TableDraft) => void;
}

function ForeignKeyList({
  base,
  draft,
  dialect,
  target,
  db,
  schemas,
  onEdit,
}: ForeignKeyListProps) {
  const keys = rowKeys(draft.foreignKeys);

  return (
    <section aria-labelledby="fks-heading" className="flex flex-col gap-4">
      <h2 id="fks-heading" className="border-b border-rule pb-2 text-lg font-semibold">
        Foreign keys
      </h2>
      {draft.foreignKeys.length === 0 && (
        <p className="text-slate">
          No foreign keys. A foreign key makes the database check that a value exists in another
          table.
        </p>
      )}
      <ul className="flex flex-col gap-4">
        {draft.foreignKeys.map((fk, position) => (
          <FkCard
            key={keys[position]}
            fk={fk}
            status={foreignKeyStatus(base, fk)}
            lock={lockOf(base.foreignKeys, fk.originalName, "This foreign key can't be edited.")}
            onRemove={() => onEdit((d) => removeForeignKey(d, position))}
            onChange={(name) => onEdit((d) => updateForeignKey(d, position, { name }))}
          >
            <FkFields
              fk={fk}
              draft={draft}
              currentTable={base.ref.table}
              dialect={dialect}
              target={target}
              db={db}
              schemas={schemas}
              onChange={(change) =>
                onEdit((d) => updateForeignKey(d, position, change(d.foreignKeys[position] ?? fk)))
              }
            />
          </FkCard>
        ))}
      </ul>
      <div>
        <button
          type="button"
          disabled={draft.columns.length === 0}
          onClick={() => onEdit((d) => addForeignKey(d, newDraftForeignKey(d, dialect)))}
          className={addButtonClass}
        >
          Add foreign key
        </button>
      </div>
    </section>
  );
}

interface FkCardProps {
  fk: DraftForeignKey;
  status: keyof typeof STATUS_LABEL;
  lock: string | null;
  onChange: (name: string) => void;
  onRemove: () => void;
  children: React.ReactNode;
}

function FkCard({ fk, status, lock, onChange, onRemove, children }: FkCardProps) {
  const badge = STATUS_LABEL[status];
  return (
    <li
      className={`flex flex-col gap-3 border border-l-2 border-rule bg-white/40 p-4 ${CARD_STATUS_STYLE[status]}`}
    >
      <div className="flex flex-wrap items-center gap-3">
        {lock === null ? (
          <input
            aria-label={`Name of foreign key ${fk.name || "new"}`}
            value={fk.name}
            spellCheck={false}
            onChange={(event) => onChange(event.target.value)}
            className={`${cellInputClass} max-w-xs flex-1`}
          />
        ) : (
          <p className="font-mono font-semibold">{fk.name}</p>
        )}
        {badge !== null && <span className="text-sm font-medium text-flag">{badge}</span>}
        <button
          type="button"
          aria-label={`Remove foreign key ${fk.name || "new"}`}
          onClick={onRemove}
          className={`${removeButtonClass} ml-auto`}
        >
          Remove
        </button>
      </div>
      {lock === null ? (
        children
      ) : (
        <>
          <p className="font-mono text-sm">
            {`(${fk.columns.join(", ")}) → ${fk.refSchema === null ? "" : `${fk.refSchema}.`}`}
            {`${fk.refTable} (${fk.refColumns.join(", ")}), on delete `}
            {`${describeAction(fk.onDelete)}, on update ${describeAction(fk.onUpdate)}`}
          </p>
          <p className="text-sm text-slate">Can't be edited: {lock} It can still be removed.</p>
        </>
      )}
    </li>
  );
}

interface ReferencedByProps {
  incoming: readonly IncomingForeignKey[];
  target: string;
  db: string;
  dialect: Dialect;
}

function ReferencedBy({ incoming, target, db, dialect }: ReferencedByProps) {
  return (
    <section aria-labelledby="referenced-heading" className="flex flex-col gap-3">
      <h2 id="referenced-heading" className="border-b border-rule pb-2 text-lg font-semibold">
        Referenced by
      </h2>
      {incoming.length === 0 ? (
        <p className="text-slate">No other table has a foreign key to this one.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {incoming.map((fk) => (
            <li key={`${fk.fromSchema}.${fk.fromTable}.${fk.name}`} className="font-mono text-sm">
              <Link
                href={tableHref(
                  target,
                  db,
                  dialect === "postgres" ? fk.fromSchema : null,
                  fk.fromTable,
                  "foreign-keys",
                )}
                className="font-semibold underline underline-offset-4"
              >
                {fk.fromSchema === null ? fk.fromTable : `${fk.fromSchema}.${fk.fromTable}`}
              </Link>
              {` (${fk.columns.join(", ")}) → (${fk.refColumns.join(", ")}) via ${fk.name}`}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
