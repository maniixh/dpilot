import type { SchemaOptions, TableDesign, TableDraft } from "@dpilot/shared";
import type { ReactNode } from "react";
import { useSchemaOptions } from "../../api/schema.ts";
import { ErrorLine } from "../explorer/ServerOverview.tsx";
import type { TableDesigner } from "./use-table-designer.ts";

export interface LoadedDesigner {
  base: TableDesign;
  draft: TableDraft;
  options: SchemaOptions;
}

interface DesignerGateProps {
  designer: TableDesigner;
  target: string;
  db: string;
  children: (loaded: LoadedDesigner) => ReactNode;
}

/** Waits for the design and the schema options, then renders the tab with both. */
export function DesignerGate({ designer, target, db, children }: DesignerGateProps) {
  const options = useSchemaOptions(target, db);
  const { base, draft, query } = designer;

  if (base === null || draft === null) {
    return query.isPending ? (
      <p className="text-slate">Loading structure…</p>
    ) : (
      <ErrorLine error={query.error} onRetry={() => void query.refetch()} />
    );
  }
  if (options.data === undefined) {
    return options.isPending ? (
      <p className="text-slate">Loading structure…</p>
    ) : (
      <ErrorLine error={options.error} onRetry={() => void options.refetch()} />
    );
  }
  return <>{children({ base, draft, options: options.data })}</>;
}
