import { getEngine, type ObjectGroups, routineLabel } from "@dpilot/shared";
import { Link } from "wouter";
import { useObjects, useSchemas } from "../../api/explorer.ts";
import { buttonClass } from "../../ui/button.ts";
import { editorHref, tableHref, targetHref } from "./paths.ts";
import { ErrorLine, OverviewHeader, useTarget } from "./ServerOverview.tsx";

const GROUPS = [
  { key: "tables", label: "Tables", empty: "No tables." },
  { key: "views", label: "Views", empty: "No views." },
  { key: "procedures", label: "Procedures", empty: "No procedures." },
  { key: "functions", label: "Functions", empty: "No functions." },
] as const;

function groupEntries(groups: ObjectGroups, key: (typeof GROUPS)[number]["key"]) {
  if (key === "tables") {
    return groups.tables.map((name) => ({
      key: name,
      name,
      label: name,
      linked: true,
      materialized: false,
    }));
  }
  if (key === "views") {
    return groups.views.map((view) => ({
      key: view.name,
      name: view.name,
      label: view.name,
      linked: true,
      materialized: view.materialized,
    }));
  }
  return groups[key].map((entry) => ({
    key: routineLabel(entry),
    name: entry.name,
    label: routineLabel(entry),
    linked: false,
    materialized: false,
  }));
}

const GROUP_HEADING =
  "flex items-baseline justify-between border-b border-rule pb-2 text-lg font-semibold";

export function DatabaseOverview({ target, db }: { target: string; db: string }) {
  const state = useTarget(target);
  const summary = state.status === "found" ? state.summary : undefined;
  const label = summary?.label ?? target;

  return (
    <div className="flex flex-col gap-12">
      <OverviewHeader
        title={db}
        subline={summary === undefined ? label : `${getEngine(summary.engine).label} on ${label}`}
        back={{ href: targetHref(target), label: `Back to ${label}` }}
      >
        <Link href={editorHref(target, db)} className={`${buttonClass.secondary} mt-6`}>
          Open SQL editor
        </Link>
      </OverviewHeader>
      {state.status === "loading" ? (
        <p className="text-slate">Loading…</p>
      ) : state.status === "error" ? (
        <ErrorLine error={state.error} onRetry={state.retry} />
      ) : state.status === "unavailable" ? (
        <p role="alert" className="border-l-2 border-down pl-4">
          {state.message}
        </p>
      ) : state.status === "missing" ? (
        <p role="alert" className="border-l-2 border-down pl-4">
          Dpilot doesn't know this server. It may have been removed.
        </p>
      ) : state.summary.engine === "postgres" ? (
        <Schemas target={target} db={db} />
      ) : (
        <Objects target={target} db={db} schema={null} />
      )}
    </div>
  );
}

function Schemas({ target, db }: { target: string; db: string }) {
  const schemas = useSchemas(target, db, true);
  if (schemas.data === undefined) {
    return schemas.isPending ? (
      <p className="text-slate">Loading schemas…</p>
    ) : (
      <ErrorLine error={schemas.error} onRetry={() => void schemas.refetch()} />
    );
  }
  if (schemas.data.length === 0) return <p className="text-slate">No schemas.</p>;
  return (
    <div className="flex flex-col gap-12">
      {schemas.data.map((schema) => (
        <section key={schema.name} aria-label={`Schema ${schema.name}`}>
          <h2 className="mb-4 font-mono text-2xl font-semibold tracking-tight break-all">
            {schema.name}
          </h2>
          <Objects target={target} db={db} schema={schema.name} />
        </section>
      ))}
    </div>
  );
}

function Objects({ target, db, schema }: { target: string; db: string; schema: string | null }) {
  const objects = useObjects(target, db, schema, true);
  if (objects.data === undefined) {
    return objects.isPending ? (
      <p className="text-slate">Loading…</p>
    ) : (
      <ErrorLine error={objects.error} onRetry={() => void objects.refetch()} />
    );
  }
  return <Groups target={target} db={db} schema={schema} groups={objects.data} />;
}

function Groups({
  target,
  db,
  schema,
  groups,
}: {
  target: string;
  db: string;
  schema: string | null;
  groups: ObjectGroups;
}) {
  return (
    <div className="grid gap-10 sm:grid-cols-2">
      {GROUPS.map((group) => (
        <section key={group.key}>
          <h3 className={GROUP_HEADING}>
            {group.label}
            <span className="text-sm font-normal text-slate">{groups[group.key].length}</span>
          </h3>
          {groups[group.key].length === 0 ? (
            <p className="py-3 text-slate">{group.empty}</p>
          ) : (
            <ul className="divide-y divide-rule">
              {groupEntries(groups, group.key).map((entry) => (
                <li key={entry.key} className="py-2 font-mono text-sm break-all">
                  {entry.linked ? (
                    <Link
                      href={tableHref(target, db, schema, entry.name)}
                      className="underline-offset-4 hover:underline"
                    >
                      {entry.label}
                    </Link>
                  ) : (
                    entry.label
                  )}
                  {entry.materialized && (
                    <span className="ml-2 font-sans text-xs text-slate">materialized</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}
