import type { Dialect, SchemaOptions, TableDesign, TableDraft } from "@dpilot/shared";
import { useState } from "react";
import { ChecksEditor } from "./ChecksEditor.tsx";
import { ColumnGrid } from "./ColumnGrid.tsx";
import { ColumnPanel } from "./ColumnPanel.tsx";
import { columnLock } from "./draft-model.ts";
import { TableOptionsForm } from "./TableOptionsForm.tsx";

interface DraftEditorProps {
  draft: TableDraft;
  /** The design the draft started from; null when creating a table. */
  base: TableDesign | null;
  dialect: Dialect;
  options: SchemaOptions;
  onEdit: (change: (draft: TableDraft) => TableDraft) => void;
}

/** The parts of a table that both the Structure tab and Create table edit the same way. */
export function DraftEditor({ draft, base, dialect, options, onEdit }: DraftEditorProps) {
  const [selected, setSelected] = useState(0);
  const index = Math.min(selected, draft.columns.length - 1);
  const column = draft.columns[index];
  const original =
    base?.columns.find((candidate) => candidate.name === column?.originalName) ?? null;

  return (
    <div className="flex flex-col gap-8">
      <TableOptionsForm
        draft={draft}
        dialect={dialect}
        options={options}
        currentAutoIncrement={base?.options.autoIncrement ?? null}
        onChange={onEdit}
      />
      <section aria-labelledby="structure-columns" className="flex flex-col gap-3">
        <h2 id="structure-columns" className="border-b border-rule pb-2 text-lg font-semibold">
          Columns
        </h2>
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <ColumnGrid
            draft={draft}
            base={base}
            options={options}
            selected={index}
            onSelect={setSelected}
            onEdit={onEdit}
          />
          <ColumnPanel
            draft={draft}
            index={index}
            lock={base === null || column === undefined ? null : columnLock(base, column)}
            originalType={original?.type ?? null}
            dialect={dialect}
            options={options}
            onEdit={onEdit}
          />
        </div>
      </section>
      <ChecksEditor draft={draft} base={base} features={options.features} onEdit={onEdit} />
    </div>
  );
}
