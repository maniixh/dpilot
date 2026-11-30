import type { Dialect, DraftForeignKey, FkAction, TableDraft } from "@dpilot/shared";
import { useId } from "react";
import { useObjects } from "../../api/explorer.ts";
import { useDesign } from "../../api/schema.ts";
import { addButtonClass, removeButtonClass, selectClass } from "./editor-styles.ts";
import {
  addFkPair,
  fkActions,
  fkTypeWarnings,
  removeFkPair,
  setFkTarget,
  slotKeys,
  updateFkPair,
} from "./key-model.ts";
import { describeAction } from "./present.ts";

interface FkFieldsProps {
  fk: DraftForeignKey;
  draft: TableDraft;
  /** The table's name before this draft, so a self-reference follows the draft's columns. */
  currentTable: string;
  dialect: Dialect;
  target: string;
  db: string;
  /** Postgres schemas of the database; null on MySQL, where the table's own database is used. */
  schemas: readonly string[] | null;
  onChange: (change: (fk: DraftForeignKey) => DraftForeignKey) => void;
}

const withCurrent = (names: readonly string[], current: string): string[] =>
  current === "" || names.includes(current) ? [...names] : [current, ...names];

/** The inputs of an editable foreign key: target table, column pairs and referential actions. */
export function FkFields(props: FkFieldsProps) {
  const { fk, draft, currentTable, dialect, target, db, schemas, onChange } = props;
  const uid = useId();
  const tableSchema = dialect === "postgres" ? (fk.refSchema ?? draft.ref.schema) : null;
  const objects = useObjects(target, db, tableSchema, true);
  const tables = objects.data?.tables ?? [];
  const selfReference =
    fk.refTable === currentTable && (tableSchema === null || tableSchema === draft.ref.schema);
  const refDesign = useDesign(
    target,
    db,
    { schema: tableSchema, table: fk.refTable },
    fk.refTable !== "" && !selfReference,
  );
  const refColumns = selfReference
    ? draft.columns.map((column) => ({ name: column.name, type: column.type }))
    : (refDesign.data?.columns ?? []);
  const localColumns = draft.columns.filter((column) => column.name !== "");
  const label = fk.name || "new foreign key";
  const warnings = fkTypeWarnings(
    fk,
    Object.fromEntries(draft.columns.map((c) => [c.name, c.type])),
    Object.fromEntries(refColumns.map((c) => [c.name, c.type])),
  );
  const keys = slotKeys(fk.columns.length);
  const actions = fkActions(dialect);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        {schemas !== null && (
          <div className="flex flex-col gap-1">
            <label htmlFor={`${uid}-schema`} className="text-sm font-medium">
              Referenced schema
            </label>
            <select
              id={`${uid}-schema`}
              value={tableSchema ?? ""}
              onChange={(event) => onChange((f) => setFkTarget(f, event.target.value, ""))}
              className={`${selectClass} w-48!`}
            >
              {withCurrent(schemas, tableSchema ?? "").map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="flex flex-col gap-1">
          <label htmlFor={`${uid}-table`} className="text-sm font-medium">
            Referenced table
          </label>
          <select
            id={`${uid}-table`}
            value={fk.refTable}
            onChange={(event) => onChange((f) => setFkTarget(f, tableSchema, event.target.value))}
            className={`${selectClass} w-56!`}
          >
            <option value="" disabled>
              Choose a table
            </option>
            {withCurrent(tables, fk.refTable).map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <ul className="flex flex-col gap-2" aria-label={`Column pairs of ${label}`}>
        {fk.columns.map((column, position) => (
          <li key={keys[position]} className="flex flex-wrap items-center gap-2">
            <select
              aria-label={`Column ${position + 1} of ${label}`}
              value={column}
              onChange={(event) =>
                onChange((f) => updateFkPair(f, position, { column: event.target.value }))
              }
              className={`${selectClass} w-48!`}
            >
              <option value="" disabled>
                Choose a column
              </option>
              {withCurrent(
                localColumns.map((c) => c.name),
                column,
              ).map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <span aria-hidden="true">→</span>
            <select
              aria-label={`Referenced column ${position + 1} of ${label}`}
              value={fk.refColumns[position] ?? ""}
              disabled={fk.refTable === ""}
              onChange={(event) =>
                onChange((f) => updateFkPair(f, position, { refColumn: event.target.value }))
              }
              className={`${selectClass} w-48!`}
            >
              <option value="" disabled>
                Choose a column
              </option>
              {withCurrent(
                refColumns.map((c) => c.name),
                fk.refColumns[position] ?? "",
              ).map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-label={`Remove column pair ${position + 1} from ${label}`}
              disabled={fk.columns.length <= 1}
              onClick={() => onChange((f) => removeFkPair(f, position))}
              className={removeButtonClass}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
      <div>
        <button type="button" onClick={() => onChange(addFkPair)} className={addButtonClass}>
          Add column pair to {label}
        </button>
      </div>

      {warnings.length > 0 && (
        <ul className="flex flex-col gap-1 text-sm text-slate" aria-label="Type warnings">
          {warnings.map((warning) => (
            <li key={warning}>Check: {warning}</li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap gap-x-6 gap-y-3">
        <ActionSelect
          id={`${uid}-delete`}
          label="On delete"
          value={fk.onDelete}
          actions={actions}
          onChange={(onDelete) => onChange((f) => ({ ...f, onDelete }))}
        />
        <ActionSelect
          id={`${uid}-update`}
          label="On update"
          value={fk.onUpdate}
          actions={actions}
          onChange={(onUpdate) => onChange((f) => ({ ...f, onUpdate }))}
        />
      </div>
    </div>
  );
}

interface ActionSelectProps {
  id: string;
  label: string;
  value: FkAction;
  actions: readonly FkAction[];
  onChange: (action: FkAction) => void;
}

function ActionSelect({ id, label, value, actions, onChange }: ActionSelectProps) {
  const choices = actions.includes(value) ? actions : [...actions, value];
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <select
        id={id}
        value={value}
        onChange={(event) => {
          const next = choices.find((action) => action === event.target.value);
          if (next !== undefined) onChange(next);
        }}
        className={`${selectClass} w-40!`}
      >
        {choices.map((action) => (
          <option key={action} value={action}>
            {describeAction(action)}
          </option>
        ))}
      </select>
    </div>
  );
}
