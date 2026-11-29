import type { TableRef } from "@dpilot/shared";
import { useState } from "react";
import { type TableAction, TableOpFlow } from "./TableOpFlow.tsx";

interface TableActionsProps {
  target: string;
  db: string;
  tableRef: TableRef;
  /** A rename, truncate or drop went through. */
  onApplied: () => void;
}

const ACTIONS: { action: TableAction; label: string; danger: boolean }[] = [
  { action: "rename", label: "Rename", danger: false },
  { action: "truncate", label: "Truncate", danger: true },
  { action: "drop", label: "Drop", danger: true },
];

/** Rename, truncate and drop for the table on screen. */
export function TableActions({ target, db, tableRef, onApplied }: TableActionsProps) {
  const [open, setOpen] = useState<TableAction | null>(null);
  return (
    <fieldset aria-label="Table actions" className="flex flex-wrap gap-2">
      {ACTIONS.map(({ action, label, danger }) => (
        <button
          key={action}
          type="button"
          onClick={() => setOpen(action)}
          className={`rounded-md border px-3 py-1 text-sm font-medium hover:bg-white/50 ${
            danger ? "border-down/50 text-down hover:border-down" : "border-ink/30 hover:border-ink"
          }`}
        >
          {label}
        </button>
      ))}
      {open !== null && (
        <TableOpFlow
          target={target}
          db={db}
          tableRef={tableRef}
          action={open}
          onApplied={onApplied}
          onClose={() => setOpen(null)}
        />
      )}
    </fieldset>
  );
}
