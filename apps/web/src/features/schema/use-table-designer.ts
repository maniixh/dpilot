import type { TableDesign, TableDraft, TableRef } from "@dpilot/shared";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import { useDesign } from "../../api/schema.ts";
import { tableHref } from "../explorer/paths.ts";
import { changeCount, draftFromDesign } from "./draft-model.ts";

interface Edit {
  base: TableDesign;
  draft: TableDraft;
}

export interface TableDesigner {
  query: ReturnType<typeof useDesign>;
  /** The design the draft started from, and the draft; null until the design has loaded. */
  base: TableDesign | null;
  draft: TableDraft | null;
  changes: number;
  /** The table changed since the draft started, so applying it would overwrite that. */
  stale: boolean;
  edit: (change: (draft: TableDraft) => TableDraft) => void;
  discard: () => void;
  markStale: () => void;
  /** The draft was applied; follows the table if the apply renamed it. */
  applied: () => void;
}

/**
 * One draft for the table, shared by every structure tab. Until the first edit the draft just
 * follows the loaded design; after that it keeps the design it started from, so a refetch
 * that finds a newer version shows a stale banner instead of replacing the user's edits.
 */
export function useTableDesigner(
  target: string,
  db: string,
  tableRef: TableRef,
  enabled: boolean,
): TableDesigner {
  const query = useDesign(target, db, tableRef, enabled);
  const [, navigate] = useLocation();
  const [edit, setEdit] = useState<Edit | null>(null);
  const [serverStale, setServerStale] = useState(false);
  const [movedTo, setMovedTo] = useState<TableRef | null>(null);

  const loaded = query.data;
  const fresh = useMemo<Edit | null>(
    () => (loaded === undefined ? null : { base: loaded, draft: draftFromDesign(loaded) }),
    [loaded],
  );
  const current = edit ?? fresh;

  useEffect(() => {
    if (movedTo === null) return;
    navigate(tableHref(target, db, movedTo.schema, movedTo.table, "structure"), {
      replace: true,
    });
  }, [movedTo, target, db, navigate]);

  const change = useCallback(
    (apply: (draft: TableDraft) => TableDraft) =>
      setEdit((previous) => {
        const from = previous ?? fresh;
        return from === null ? null : { base: from.base, draft: apply(from.draft) };
      }),
    [fresh],
  );
  const discard = useCallback(() => {
    setEdit(null);
    setServerStale(false);
  }, []);
  const applied = useCallback(() => {
    const renamed = edit !== null && edit.draft.ref.table !== edit.base.ref.table;
    if (renamed && edit !== null) setMovedTo(edit.draft.ref);
    discard();
  }, [edit, discard]);

  const versionMoved =
    edit !== null && loaded !== undefined && loaded.version !== edit.base.version;

  return {
    query,
    base: current?.base ?? null,
    draft: current?.draft ?? null,
    changes: current === null ? 0 : changeCount(current.base, current.draft),
    stale: serverStale || versionMoved,
    edit: change,
    discard,
    markStale: () => setServerStale(true),
    applied,
  };
}
