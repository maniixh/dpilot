import type { DependencyEntry, Dialect } from "@dpilot/shared";
import { Link } from "wouter";
import { dependencyLink } from "./dependency-model.ts";

const LIST_HEADING =
  "flex items-baseline justify-between border-b border-rule pb-2 text-lg font-semibold";

interface DependenciesTabProps {
  target: string;
  db: string;
  schema: string | null;
  dialect: Dialect;
  uses: readonly DependencyEntry[];
  usedBy: readonly DependencyEntry[];
}

export function DependenciesTab({ uses, usedBy, ...place }: DependenciesTabProps) {
  return (
    <div className="grid gap-10 sm:grid-cols-2">
      <DependencyList
        {...place}
        title="Uses"
        empty="This view doesn't use any other object."
        entries={uses}
      />
      <DependencyList {...place} title="Used by" empty="No view uses this one." entries={usedBy} />
    </div>
  );
}

function DependencyList({
  target,
  db,
  schema,
  dialect,
  title,
  empty,
  entries,
}: Omit<DependenciesTabProps, "uses" | "usedBy"> & {
  title: string;
  empty: string;
  entries: readonly DependencyEntry[];
}) {
  return (
    <section>
      <h2 className={LIST_HEADING}>
        {title}
        <span className="text-sm font-normal text-slate">{entries.length}</span>
      </h2>
      {entries.length === 0 ? (
        <p className="py-3 text-slate">{empty}</p>
      ) : (
        <ul className="divide-y divide-rule">
          {entries.map((entry) => {
            const link = dependencyLink(dialect, { target, db, schema }, entry);
            return (
              <li
                key={`${entry.kind}:${link.label}`}
                className="flex items-baseline justify-between gap-4 py-2"
              >
                <Link
                  href={link.href}
                  className="font-mono text-sm break-all underline-offset-4 hover:underline"
                >
                  {link.label}
                </Link>
                <span className="shrink-0 text-sm text-slate">{link.kind}</span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
