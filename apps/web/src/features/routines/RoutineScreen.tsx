import {
  type Dialect,
  dialectOf,
  getEngine,
  type RoutineDetails,
  type RoutineRef,
  routineLabel,
} from "@dpilot/shared";
import { lazy, Suspense, useState } from "react";
import { Link, useSearch } from "wouter";
import { useIsReadOnlyTarget } from "../../api/connections.ts";
import { useRoutine } from "../../api/definitions.ts";
import { buttonClass } from "../../ui/button.ts";
import { Fact, Facts } from "../../ui/Facts.tsx";
import {
  databaseHref,
  editDefinitionHref,
  parseRoutineTab,
  ROUTINE_TABS,
  type RoutineTab,
  routineHref,
} from "../explorer/paths.ts";
import { ErrorLine, useTarget } from "../explorer/ServerOverview.tsx";
import { DropDefinitionFlow } from "./DropDefinitionFlow.tsx";
import { RunForm } from "./RunForm.tsx";
import { draftKey } from "./run-model.ts";
import { SCREEN_PANEL_ID, ScreenTabs, screenTabId } from "./ScreenTabs.tsx";
import { TargetStatus } from "./TargetStatus.tsx";

const DefinitionTab = lazy(() => import("./DefinitionTab.tsx"));

interface RoutineScreenProps {
  target: string;
  db: string;
  routine: RoutineRef;
}

const TAB_LABELS: Record<RoutineTab, string> = {
  details: "Details",
  definition: "Definition",
  run: "Run",
};

const MODE_LABELS: Record<RoutineDetails["params"][number]["mode"], string> = {
  in: "IN",
  out: "OUT",
  inout: "INOUT",
  variadic: "VARIADIC",
};

export function RoutineScreen({ target, db, routine }: RoutineScreenProps) {
  const state = useTarget(target);
  const summary = state.status === "found" ? state.summary : undefined;
  const query = useRoutine(target, db, routine);
  const readOnly = useIsReadOnlyTarget(target);
  const details = query.data;
  const [dropping, setDropping] = useState(false);
  const requested = parseRoutineTab(useSearch());
  // Trigger functions only run from their triggers, so they have no Run tab. Until the details
  // load, a link to Run keeps its tab rather than flashing Details.
  const runnable = details === undefined ? requested === "run" : !details.trigger;
  const tabs = ROUTINE_TABS.filter((tab) => tab !== "run" || runnable).map((tab) => ({
    id: tab,
    label: TAB_LABELS[tab],
  }));
  const tab = tabs.some((entry) => entry.id === requested) ? requested : "details";

  const { schema } = routine;
  const where = schema === null ? db : `${db} · ${schema}`;
  const server =
    summary === undefined ? "" : ` · ${getEngine(summary.engine).label} on ${summary.label}`;
  const kind = details?.trigger
    ? details.managedTrigger
      ? "Trigger function (managed by Dpilot)"
      : "Trigger function"
    : routine.kind === "procedure"
      ? "Procedure"
      : "Function";
  const editHref = (args: string | null) =>
    editDefinitionHref(target, db, schema, routine.kind, routine.name, args);
  // Not on read-only connections, nor for a trigger function Dpilot manages from the table.
  const editable =
    details !== undefined && summary !== undefined && !readOnly && !details.managedTrigger;

  return (
    <div className="flex flex-col gap-5">
      <header>
        <Link href={databaseHref(target, db)} className={buttonClass.quiet}>
          Back to {db}
        </Link>
        <h1 className="mt-3 font-mono text-2xl font-semibold tracking-tight break-all">
          {routineLabel(routine)}
        </h1>
        <p className="mt-1 text-slate">{`${kind} in ${where}${server}`}</p>
        {editable && (
          <div className="mt-3 flex flex-wrap items-center gap-3">
            {details.definition !== null && (
              <Link href={editHref(details.ref.args)} className={`${buttonClass.secondary} py-1.5`}>
                Edit
              </Link>
            )}
            <button
              type="button"
              onClick={() => setDropping(true)}
              className={`${buttonClass.secondary} py-1.5`}
            >
              Drop…
            </button>
          </div>
        )}
        {dropping && details !== undefined && summary !== undefined && (
          <DropDefinitionFlow
            object={{ target, db, ...details.ref }}
            engine={summary.engine}
            version={details.version}
            onClose={() => setDropping(false)}
          />
        )}
      </header>

      <ScreenTabs
        label="Routine sections"
        tabs={tabs}
        active={tab}
        hrefOf={(next) => routineHref(target, db, schema, routine, next)}
      />
      <div
        role="tabpanel"
        id={SCREEN_PANEL_ID}
        aria-labelledby={screenTabId(tab)}
        className="flex flex-col gap-5"
      >
        {state.status !== "found" ? (
          <TargetStatus state={state} />
        ) : details === undefined ? (
          query.isError ? (
            <ErrorLine error={query.error} onRetry={() => void query.refetch()} />
          ) : (
            <p className="text-slate">Loading…</p>
          )
        ) : tab === "definition" ? (
          <Suspense fallback={<p className="text-slate">Loading the editor…</p>}>
            <DefinitionTab
              target={target}
              db={db}
              dialect={dialectOf(state.summary.engine)}
              subject={routine.kind}
              text={details.definition}
              note={details.definitionNote}
              generated={false}
            />
          </Suspense>
        ) : tab === "run" ? (
          <RunForm
            // A different routine starts from its own remembered draft.
            key={draftKey(target, db, details.ref)}
            target={target}
            db={db}
            dialect={dialectOf(state.summary.engine)}
            details={details}
            readOnly={readOnly}
          />
        ) : (
          <DetailsTab details={details} dialect={dialectOf(state.summary.engine)} />
        )}
      </div>
    </div>
  );
}

/** "SETOF integer", "TABLE(id integer, …)" or the plain return type; null for procedures. */
function describeReturns(details: RoutineDetails): string | null {
  if (details.returnColumns !== null) {
    const columns = details.returnColumns.map((column) => `${column.name} ${column.type}`);
    return `TABLE(${columns.join(", ")})`;
  }
  if (details.returns === null) return null;
  return details.returnsSet ? `SETOF ${details.returns}` : details.returns;
}

function DetailsTab({ details, dialect }: { details: RoutineDetails; dialect: Dialect }) {
  const returns = describeReturns(details);
  return (
    <div className="flex flex-col gap-10">
      <ParamsTable params={details.params} dialect={dialect} />
      <Facts title="About">
        {returns !== null && (
          <Fact term="Returns" mono>
            {returns}
          </Fact>
        )}
        <Fact term="Language">{details.language}</Fact>
        <Fact term="Security">
          {details.security === "definer" ? "Definer (runs as its owner)" : "Invoker"}
        </Fact>
        {details.deterministic !== null && (
          <Fact term="Deterministic">{details.deterministic ? "Yes" : "No"}</Fact>
        )}
        {details.volatility !== null && (
          <Fact term="Volatility">
            {details.volatility.charAt(0).toUpperCase() + details.volatility.slice(1)}
          </Fact>
        )}
        {details.dataAccess !== null && <Fact term="SQL data access">{details.dataAccess}</Fact>}
        <Fact term={dialect === "mysql" ? "Definer" : "Owner"} mono>
          {details.owner}
        </Fact>
        <Fact term="Comment">{details.comment === "" ? "—" : details.comment}</Fact>
      </Facts>
    </div>
  );
}

function ParamsTable({ params, dialect }: { params: RoutineDetails["params"]; dialect: Dialect }) {
  return (
    <section>
      <h2 className="border-b border-rule pb-2 text-lg font-semibold">Parameters</h2>
      {params.length === 0 ? (
        <p className="py-3 text-slate">No parameters.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-rule text-sm text-slate">
                <th scope="col" className="py-2 pr-6 font-medium">
                  Name
                </th>
                <th scope="col" className="py-2 pr-6 font-medium">
                  Mode
                </th>
                <th scope="col" className="py-2 pr-6 font-medium">
                  Type
                </th>
                {dialect === "postgres" && (
                  <th scope="col" className="py-2 font-medium">
                    Default
                  </th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-rule">
              {params.map((param, index) => (
                // Parameters can be unnamed on PostgreSQL, and the order is what identifies them.
                // biome-ignore lint/suspicious/noArrayIndexKey: the list is fixed per routine
                <tr key={index}>
                  <td className="py-2 pr-6 font-mono text-sm break-all">
                    {param.name ?? <span className="font-sans text-slate">Unnamed</span>}
                  </td>
                  <td className="py-2 pr-6 font-mono text-sm">{MODE_LABELS[param.mode]}</td>
                  <td className="py-2 pr-6 font-mono text-sm">{param.type}</td>
                  {dialect === "postgres" && (
                    <td className="py-2 font-mono text-sm break-all">
                      {param.default ?? <span className="font-sans text-slate">—</span>}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
