import { dialectOf, getEngine, type ViewDetails } from "@dpilot/shared";
import { lazy, Suspense, useMemo, useState } from "react";
import { Link, useSearch } from "wouter";
import { useIsReadOnlyTarget } from "../../api/connections.ts";
import { useView } from "../../api/definitions.ts";
import { buttonClass } from "../../ui/button.ts";
import { TableScreen } from "../data/TableScreen.tsx";
import {
  databaseHref,
  editDefinitionHref,
  parseViewTab,
  type ViewTab,
  viewHref,
} from "../explorer/paths.ts";
import { ErrorLine, useTarget } from "../explorer/ServerOverview.tsx";
import { DependenciesTab } from "./DependenciesTab.tsx";
import { DropDefinitionFlow } from "./DropDefinitionFlow.tsx";
import { RefreshDialog } from "./RefreshDialog.tsx";
import { SCREEN_PANEL_ID, ScreenTabs, screenTabId } from "./ScreenTabs.tsx";
import { TargetStatus } from "./TargetStatus.tsx";
import { viewTabs } from "./view-model.ts";

const DefinitionTab = lazy(() => import("./DefinitionTab.tsx"));

interface ViewScreenProps {
  target: string;
  db: string;
  schema: string | null;
  name: string;
}

const TAB_LABELS: Record<ViewTab, string> = {
  data: "Data",
  columns: "Columns",
  definition: "Definition",
  dependencies: "Dependencies",
};

export function ViewScreen({ target, db, schema, name }: ViewScreenProps) {
  const state = useTarget(target);
  const summary = state.status === "found" ? state.summary : undefined;
  const ref = useMemo(() => ({ schema, table: name }), [schema, name]);
  const view = useView(target, db, ref);
  const details = view.data;
  const readOnly = useIsReadOnlyTarget(target);
  const [refreshing, setRefreshing] = useState(false);
  const [dropping, setDropping] = useState(false);
  // Dependencies only exist where the engine reports them (not MariaDB or MySQL before 8.0.13).
  const hasDependencies = details === undefined ? null : details.dependencies !== null;
  const { tabs, active: tab } = viewTabs(parseViewTab(useSearch()), hasDependencies);

  const where = schema === null ? db : `${db} · ${schema}`;
  const server =
    summary === undefined ? "" : ` · ${getEngine(summary.engine).label} on ${summary.label}`;
  const kind = details?.materialized === true ? "Materialized view" : "View";
  const definitionKind = details?.materialized === true ? "materialized_view" : "view";
  const materialized = details?.materialized === true && state.status === "found";
  // Read-only connections can't change definitions, so Edit and Drop aren't offered there.
  const editable = details !== undefined && summary !== undefined && !readOnly;

  return (
    <div className="flex flex-col gap-5">
      <header>
        <Link href={databaseHref(target, db)} className={buttonClass.quiet}>
          Back to {db}
        </Link>
        <h1 className="mt-3 font-mono text-2xl font-semibold tracking-tight break-all">{name}</h1>
        <p className="mt-1 text-slate">
          {`${kind} in ${where}${server}`}
          {details?.materialized === true && details.populated !== null && (
            <span className="ml-2 font-medium text-ink">
              · {details.populated ? "Populated" : "Not populated"}
            </span>
          )}
        </p>
        {(materialized || editable) && (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            {materialized && (
              <button
                type="button"
                onClick={() => setRefreshing(true)}
                disabled={readOnly}
                className={`${buttonClass.secondary} py-1.5`}
              >
                Refresh…
              </button>
            )}
            {materialized && readOnly && (
              <span className="text-sm text-slate">
                Refresh is off on a read-only connection.
              </span>
            )}
            {editable && (
              <>
                <Link
                  href={editDefinitionHref(target, db, schema, definitionKind, name, null)}
                  className={`${buttonClass.secondary} py-1.5`}
                >
                  Edit
                </Link>
                <button
                  type="button"
                  onClick={() => setDropping(true)}
                  className={`${buttonClass.secondary} py-1.5`}
                >
                  Drop…
                </button>
              </>
            )}
          </div>
        )}
        {dropping && details !== undefined && summary !== undefined && (
          <DropDefinitionFlow
            object={{ target, db, schema, kind: definitionKind, name, args: null }}
            engine={summary.engine}
            version={details.version}
            onClose={() => setDropping(false)}
          />
        )}
        {refreshing && details !== undefined && !readOnly && (
          <RefreshDialog
            target={target}
            db={db}
            details={details}
            onClose={() => setRefreshing(false)}
          />
        )}
      </header>

      <ScreenTabs
        label="View sections"
        tabs={tabs.map((id) => ({ id, label: TAB_LABELS[id] }))}
        active={tab}
        hrefOf={(next) => viewHref(target, db, schema, name, next)}
      />
      <div
        role="tabpanel"
        id={SCREEN_PANEL_ID}
        aria-labelledby={screenTabId(tab)}
        className="flex flex-col gap-5"
      >
        {state.status !== "found" ? (
          <TargetStatus state={state} />
        ) : tab === "data" ? (
          <TableScreen target={target} db={db} schema={schema} table={name} embedded />
        ) : details === undefined ? (
          view.isPending ? (
            <p className="text-slate">Loading…</p>
          ) : (
            <ErrorLine error={view.error} onRetry={() => void view.refetch()} />
          )
        ) : tab === "columns" ? (
          <ColumnsTab columns={details.columns} />
        ) : tab === "definition" ? (
          <Suspense fallback={<p className="text-slate">Loading the editor…</p>}>
            <DefinitionTab
              target={target}
              db={db}
              dialect={dialectOf(state.summary.engine)}
              subject={details.materialized ? "materialized view" : "view"}
              text={details.definition}
              note={null}
              generated={details.generated}
            />
          </Suspense>
        ) : (
          // viewTabs only offers Dependencies once the details say there are some.
          details.dependencies !== null && (
            <DependenciesTab
              target={target}
              db={db}
              schema={schema}
              dialect={dialectOf(state.summary.engine)}
              uses={details.dependencies.uses}
              usedBy={details.dependencies.usedBy}
            />
          )
        )}
      </div>
    </div>
  );
}

function ColumnsTab({ columns }: { columns: ViewDetails["columns"] }) {
  if (columns.length === 0) {
    return (
      <p className="border border-dashed border-rule p-6 text-slate">This view has no columns.</p>
    );
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-left">
        <thead>
          <tr className="border-b border-rule text-sm text-slate">
            <th scope="col" className="py-2 pr-6 font-medium">
              Name
            </th>
            <th scope="col" className="py-2 pr-6 font-medium">
              Type
            </th>
            <th scope="col" className="py-2 pr-6 font-medium">
              Nullable
            </th>
            <th scope="col" className="py-2 font-medium">
              Comment
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-rule">
          {columns.map((column) => (
            <tr key={column.name}>
              <td className="py-2 pr-6 font-mono text-sm break-all">{column.name}</td>
              <td className="py-2 pr-6 font-mono text-sm">{column.type}</td>
              <td className="py-2 pr-6">{column.nullable ? "Yes" : "No"}</td>
              <td className="py-2 text-slate">{column.comment === "" ? "—" : column.comment}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
