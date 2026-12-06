import type { DependencyEntry, Dialect } from "@dpilot/shared";
import { routineHref, tableHref, viewHref } from "../explorer/paths.ts";

const KIND_LABELS: Record<DependencyEntry["kind"], string> = {
  table: "Table",
  view: "View",
  materialized_view: "Materialized view",
  function: "Function",
  procedure: "Procedure",
};

export interface DependencyLink {
  label: string;
  kind: string;
  href: string;
}

interface Place {
  target: string;
  db: string;
  /** The open schema on PostgreSQL; null on MySQL. */
  schema: string | null;
}

/**
 * Where a dependency lives and how to name it. On MySQL an entry's schema is another
 * database (null for this one); on PostgreSQL it's a schema in this database.
 */
export function dependencyLink(
  dialect: Dialect,
  { target, db, schema }: Place,
  entry: DependencyEntry,
): DependencyLink {
  const home =
    dialect === "mysql"
      ? { db: entry.schema ?? db, schema: null }
      : { db, schema: entry.schema ?? schema };
  const foreign = entry.schema !== null && entry.schema !== schema;
  const qualified = foreign ? `${entry.schema}.${entry.name}` : entry.name;
  const label = entry.args === null ? qualified : `${qualified}(${entry.args})`;
  const kind = KIND_LABELS[entry.kind];
  switch (entry.kind) {
    case "table":
      return { label, kind, href: tableHref(target, home.db, home.schema, entry.name) };
    case "view":
    case "materialized_view":
      return { label, kind, href: viewHref(target, home.db, home.schema, entry.name) };
    case "function":
    case "procedure": {
      const ref = { schema: home.schema, kind: entry.kind, name: entry.name, args: entry.args };
      return { label, kind, href: routineHref(target, home.db, home.schema, ref) };
    }
  }
}
