import type { TableOp, TableRef } from "@dpilot/shared";
import { useState } from "react";
import { useLocation } from "wouter";
import { useTableOp } from "../../api/schema.ts";
import { parseExplorerPath } from "../explorer/paths.ts";
import { leaveWithoutAsking } from "./LeaveGuard.tsx";
import { useOpenInEditor } from "./open-in-editor.ts";
import { tableOpRedirect } from "./ops-model.ts";
import { DropDialog, RenameDialog } from "./PromptDialogs.tsx";
import { ReviewFlow } from "./ReviewFlow.tsx";

export type TableAction = "rename" | "truncate" | "drop";

interface TableOpFlowProps {
  target: string;
  db: string;
  tableRef: TableRef;
  action: TableAction;
  onApplied?: () => void;
  onClose: () => void;
}

const CONSEQUENCE = {
  truncate: "Truncating removes every row from this table. It can't be undone.",
  drop: "Dropping deletes this table and all of its rows. It can't be undone.",
} as const;

/** Rename, truncate or drop one table: ask what's needed, preview, then apply. */
export function TableOpFlow({
  target,
  db,
  tableRef,
  action,
  onApplied,
  onClose,
}: TableOpFlowProps) {
  const [op, setOp] = useState<TableOp | null>(null);
  const [, navigate] = useLocation();
  const ops = useTableOp(target, db);
  const openInEditor = useOpenInEditor(target, db);
  const name = tableRef.table;

  if (op !== null) {
    return (
      <ReviewFlow
        load={() => ops.preview.mutateAsync({ ref: tableRef, op })}
        run={(confirmed) => ops.apply.mutateAsync({ ref: tableRef, op, confirmed })}
        onOpenInEditor={openInEditor}
        onCancel={onClose}
        onDone={() => {
          onClose();
          onApplied?.();
          const here = window.location;
          const to = tableOpRedirect(parseExplorerPath(here.pathname), here.search, op, {
            target,
            db,
            ref: tableRef,
          });
          // The unsaved draft belongs to the table that just changed, so it isn't worth asking.
          if (to !== null) leaveWithoutAsking(() => navigate(to));
        }}
      />
    );
  }
  if (action === "rename") {
    return (
      <RenameDialog
        title={`Rename ${name}`}
        current={name}
        onCancel={onClose}
        onSubmit={(to) => setOp({ kind: "rename", to })}
      />
    );
  }
  return (
    <DropDialog
      title={action === "drop" ? `Drop ${name}` : `Truncate ${name}`}
      name={name}
      consequence={CONSEQUENCE[action]}
      onCancel={onClose}
      onSubmit={() => setOp({ kind: action })}
    />
  );
}
