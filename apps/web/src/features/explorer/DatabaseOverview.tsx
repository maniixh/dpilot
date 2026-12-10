import { getEngine, type ObjectGroups } from "@dpilot/shared";
import { Link } from "wouter";
import { useObjects, useSchemas } from "../../api/explorer.ts";
import { buttonClass } from "../../ui/button.ts";
import { OBJECT_GROUPS, objectEntries } from "./object-entries.ts";
import { editorHref, erdHref, printHref, targetHref } from "./paths.ts";
import { ErrorLine, OverviewHeader, useTarget } from "./ServerOverview.tsx";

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
        <div className="mt-6 flex flex-wrap gap-3">
          <Link href={editorHref(target, db)} className={buttonClass.secondary}>
            Open SQL editor
          </Link>
          {summary !== undefined && summary.engine !== "postgres" && (
            <>
              <Link href={erdHref(target, db, null)} className={buttonClass.secondary}>
                Diagram
              </Link>
              <Link href={printHref(target, db, null)} className={buttonClass.secondary}>
                Print schema
              </Link>
            </>
          )}
        </div>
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
          <div className="mb-4 flex flex-wrap items-baseline gap-x-4">
            <h2 className="font-mono text-2xl font-semibold tracking-tight break-all">
              {schema.name}
            </h2>
            <Link href={erdHref(target, db, schema.name)} className={buttonClass.quiet}>
              Diagram
            </Link>
            <Link href={printHref(target, db, schema.name)} className={buttonClass.quiet}>
              Print schema
            </Link>
          </div>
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
      {OBJECT_GROUPS.map((group) => (
        <section key={group.key}>
          <h3 className={GROUP_HEADING}>
            {group.label}
            <span className="text-sm font-normal text-slate">{groups[group.key].length}</span>
          </h3>
          {groups[group.key].length === 0 ? (
            <p className="py-3 text-slate">{group.empty}</p>
          ) : (
            <ul className="divide-y divide-rule">
              {objectEntries(groups, group.key, { target, db, schema }).map((entry) => (
                <li key={entry.key} className="py-2 font-mono text-sm break-all">
                  <Link href={entry.href} className="underline-offset-4 hover:underline">
                    {entry.label}
                  </Link>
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
