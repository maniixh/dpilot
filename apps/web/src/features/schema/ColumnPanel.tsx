import type { Dialect, DraftColumn, SchemaOptions, TableDraft } from "@dpilot/shared";
import { type ReactNode, useId } from "react";
import { inputClass } from "../../ui/form.tsx";
import { moveColumn, updateColumn } from "./draft-model.ts";

interface ColumnPanelProps {
  draft: TableDraft;
  index: number;
  /** Why the column can't be edited, or null. */
  lock: string | null;
  /** The type the column had when the draft started; a change offers a USING expression. */
  originalType: string | null;
  dialect: Dialect;
  options: SchemaOptions;
  onEdit: (change: (draft: TableDraft) => TableDraft) => void;
}

const AUTO_INCREMENT = {
  mysql: [
    { value: "none", label: "None" },
    { value: "auto_increment", label: "AUTO_INCREMENT" },
  ],
  postgres: [
    { value: "none", label: "None" },
    { value: "identity_by_default", label: "Identity (by default)" },
    { value: "identity_always", label: "Identity (always)" },
  ],
} as const;

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-semibold">
        {label}
      </label>
      {children(id)}
      {hint !== undefined && <p className="text-xs text-slate">{hint}</p>}
    </div>
  );
}

/** The less common column attributes, for the column picked in the grid. */
export function ColumnPanel(props: ColumnPanelProps) {
  const { draft, index, lock, dialect, options } = props;
  const column = draft.columns[index];
  const collationListId = useId();
  if (column === undefined) {
    return <p className="text-slate">Pick a column's Details to edit its other settings.</p>;
  }
  const patch = (change: Partial<DraftColumn>) =>
    props.onEdit((d) => updateColumn(d, index, change));
  const name = column.name === "" ? "the new column" : column.name;

  return (
    <section
      aria-label={`Details of ${name}`}
      className="flex flex-col gap-4 border-t border-rule pt-4 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-6"
    >
      <h3 className="font-mono text-lg font-semibold break-all">{name}</h3>
      {lock !== null ? (
        <p className="text-slate">Can't be edited: {lock}</p>
      ) : (
        <>
          <Field label="Comment">
            {(id) => (
              <input
                id={id}
                value={column.comment}
                onChange={(event) => patch({ comment: event.target.value })}
                className={inputClass}
              />
            )}
          </Field>
          <Field label="Auto-numbering">
            {(id) => (
              <select
                id={id}
                value={column.autoIncrement}
                onChange={(event) =>
                  patch({ autoIncrement: event.target.value as DraftColumn["autoIncrement"] })
                }
                className={inputClass}
              >
                {AUTO_INCREMENT[dialect].map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.label}
                  </option>
                ))}
                {column.autoIncrement === "sequence" && (
                  <option value="sequence">Sequence (serial)</option>
                )}
              </select>
            )}
          </Field>
          <Generated column={column} options={options} patch={patch} />
          <Field label="Collation" hint="Blank uses the table's.">
            {(id) => (
              <>
                <input
                  id={id}
                  list={collationListId}
                  value={column.collation ?? ""}
                  spellCheck={false}
                  onChange={(event) => patch({ collation: event.target.value || null })}
                  className={inputClass}
                />
                <datalist id={collationListId}>
                  {options.collations.map((collation) => (
                    <option key={collation.name} value={collation.name} />
                  ))}
                </datalist>
              </>
            )}
          </Field>
          {dialect === "mysql" && (
            <>
              <Field label="On update" hint="For example CURRENT_TIMESTAMP.">
                {(id) => (
                  <input
                    id={id}
                    value={column.onUpdate ?? ""}
                    spellCheck={false}
                    onChange={(event) => patch({ onUpdate: event.target.value || null })}
                    className={inputClass}
                  />
                )}
              </Field>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={column.invisible}
                  onChange={(event) => patch({ invisible: event.target.checked })}
                />
                Invisible (left out of SELECT *)
              </label>
            </>
          )}
          {dialect === "postgres" &&
            props.originalType !== null &&
            props.originalType !== column.type && (
              <Field
                label="USING expression"
                hint="Converts existing values to the new type, e.g. total::numeric."
              >
                {(id) => (
                  <input
                    id={id}
                    value={column.using ?? ""}
                    spellCheck={false}
                    onChange={(event) => patch({ using: event.target.value || null })}
                    className={inputClass}
                  />
                )}
              </Field>
            )}
          {options.features.columnPosition && (
            <Position draft={draft} index={index} onEdit={props.onEdit} />
          )}
        </>
      )}
    </section>
  );
}

function Generated(props: {
  column: DraftColumn;
  options: SchemaOptions;
  patch: (change: Partial<DraftColumn>) => void;
}) {
  const { column, options, patch } = props;
  const kind = column.generated?.kind ?? "none";
  return (
    <>
      <Field label="Generated">
        {(id) => (
          <select
            id={id}
            value={kind}
            onChange={(event) => {
              const next = event.target.value;
              patch({
                generated:
                  next === "stored" || next === "virtual"
                    ? { kind: next, expression: column.generated?.expression ?? "" }
                    : null,
              });
            }}
            className={inputClass}
          >
            <option value="none">Not generated</option>
            <option value="stored">Stored</option>
            <option value="virtual" disabled={!options.features.virtualGenerated}>
              Virtual{options.features.virtualGenerated ? "" : " (needs a newer server)"}
            </option>
          </select>
        )}
      </Field>
      {column.generated !== null && (
        <Field label="Generation expression">
          {(id) => (
            <input
              id={id}
              value={column.generated?.expression ?? ""}
              spellCheck={false}
              onChange={(event) =>
                column.generated !== null &&
                patch({ generated: { ...column.generated, expression: event.target.value } })
              }
              className={inputClass}
            />
          )}
        </Field>
      )}
    </>
  );
}

function Position(props: { draft: TableDraft; index: number; onEdit: ColumnPanelProps["onEdit"] }) {
  const { draft, index } = props;
  const others = draft.columns.filter((_, i) => i !== index);
  return (
    <Field label="Position">
      {(id) => (
        <select
          id={id}
          value={index}
          onChange={(event) => {
            const to = Number(event.target.value);
            props.onEdit((d) => moveColumn(d, index, to));
          }}
          className={inputClass}
        >
          {draft.columns.map((_, position) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: positions are the values
            <option key={position} value={position}>
              {position === 0 ? "First" : `After ${others[position - 1]?.name ?? ""}`}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}
