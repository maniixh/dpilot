import type { TableRef } from "@dpilot/shared";
import { useDdl } from "../../api/schema.ts";
import { CopyButton } from "../../ui/CopyButton.tsx";
import { ErrorLine } from "../explorer/ServerOverview.tsx";
import { textRows } from "./present.ts";

interface DdlTabProps {
  target: string;
  db: string;
  tableRef: TableRef;
}

export function DdlTab({ target, db, tableRef }: DdlTabProps) {
  const ddl = useDdl(target, db, tableRef);

  if (ddl.data === undefined) {
    return ddl.isPending ? (
      <p className="text-slate">Loading DDL…</p>
    ) : (
      <ErrorLine error={ddl.error} onRetry={() => void ddl.refetch()} />
    );
  }
  const text = ddl.data.ddl;

  return (
    <section aria-labelledby="ddl-title" className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-4 border-b border-rule pb-2">
        <h2 id="ddl-title" className="text-lg font-semibold">
          CREATE statement
        </h2>
        <CopyButton value={text} label="DDL" />
      </div>
      {text.trim() === "" ? (
        <p className="border border-dashed border-rule p-6 text-slate">
          The server returned no DDL for this table.
        </p>
      ) : (
        <textarea
          readOnly
          aria-label="DDL"
          value={text}
          rows={textRows(text, 30)}
          spellCheck={false}
          wrap="off"
          className="w-full resize-y border border-rule bg-white p-4 font-mono text-sm"
        />
      )}
    </section>
  );
}
