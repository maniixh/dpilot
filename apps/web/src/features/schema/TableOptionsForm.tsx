import type { Dialect, SchemaOptions, TableDraft } from "@dpilot/shared";
import { type ReactNode, useId } from "react";
import { inputClass } from "../../ui/form.tsx";

interface TableOptionsFormProps {
  draft: TableDraft;
  dialect: Dialect;
  options: SchemaOptions;
  /** The live auto-increment counter, shown as the placeholder; null for a new table. */
  currentAutoIncrement: string | null;
  onChange: (change: (draft: TableDraft) => TableDraft) => void;
}

function Field({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-semibold">
        {label}
      </label>
      {children(id)}
    </div>
  );
}

export function TableOptionsForm(props: TableOptionsFormProps) {
  const { draft, dialect, options } = props;
  const mysql = dialect === "mysql";
  const setOptions = (patch: Partial<TableDraft["options"]>) =>
    props.onChange((d) => ({ ...d, options: { ...d.options, ...patch } }));

  return (
    <fieldset className="grid gap-4 sm:grid-cols-2">
      <legend className="mb-3 border-b border-rule pb-2 text-lg font-semibold">
        <span>Table</span>
      </legend>
      <Field label="Name">
        {(id) => (
          <input
            id={id}
            value={draft.ref.table}
            spellCheck={false}
            onChange={(event) =>
              props.onChange((d) => ({ ...d, ref: { ...d.ref, table: event.target.value } }))
            }
            className={inputClass}
          />
        )}
      </Field>
      <Field label="Comment">
        {(id) => (
          <input
            id={id}
            value={draft.comment}
            onChange={(event) => props.onChange((d) => ({ ...d, comment: event.target.value }))}
            className={inputClass}
          />
        )}
      </Field>
      {mysql && (
        <>
          <Field label="Engine">
            {(id) => (
              <select
                id={id}
                value={draft.options.engine ?? ""}
                onChange={(event) => setOptions({ engine: event.target.value || null })}
                className={inputClass}
              >
                {draft.options.engine === null && <option value="">Server default</option>}
                {options.engines.map((engine) => (
                  <option key={engine} value={engine}>
                    {engine}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label="Collation">
            {(id) => (
              <select
                id={id}
                value={draft.options.collation ?? ""}
                onChange={(event) => setOptions({ collation: event.target.value || null })}
                className={inputClass}
              >
                <option value="">Database default</option>
                {options.collations.map((collation) => (
                  <option key={collation.name} value={collation.name}>
                    {collation.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
          {props.currentAutoIncrement !== null && (
            <Field label="Next AUTO_INCREMENT value">
              {(id) => (
                <input
                  id={id}
                  inputMode="numeric"
                  value={draft.options.autoIncrement ?? ""}
                  placeholder={`Currently ${props.currentAutoIncrement}`}
                  onChange={(event) =>
                    setOptions({ autoIncrement: event.target.value.trim() || null })
                  }
                  className={inputClass}
                />
              )}
            </Field>
          )}
        </>
      )}
      {!mysql && draft.ref.schema !== null && (
        <p className="text-sm text-slate sm:col-span-2">
          Schema: <span className="font-mono">{draft.ref.schema}</span>
        </p>
      )}
    </fieldset>
  );
}
