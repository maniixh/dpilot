import { type ObjectGroups, routineLabel } from "@dpilot/shared";
import { routineHref, tableHref, viewHref } from "./paths.ts";

export const OBJECT_GROUPS = [
  { key: "tables", label: "Tables", empty: "No tables." },
  { key: "views", label: "Views", empty: "No views." },
  { key: "procedures", label: "Procedures", empty: "No procedures." },
  { key: "functions", label: "Functions", empty: "No functions." },
] as const;

export type ObjectGroupKey = (typeof OBJECT_GROUPS)[number]["key"];

export interface ObjectEntry {
  /** Unique within its group: PostgreSQL overloads share a name but not a label. */
  key: string;
  name: string;
  label: string;
  /** PostgreSQL identity arguments of a routine; null otherwise. */
  args: string | null;
  materialized: boolean;
  /** A PostgreSQL trigger function: it belongs to its triggers, so menus don't edit or drop it. */
  trigger: boolean;
  href: string;
}

interface Place {
  target: string;
  db: string;
  schema: string | null;
}

/** One group's entries for the sidebar and the database page, each linked to its screen. */
export function objectEntries(
  groups: ObjectGroups,
  key: ObjectGroupKey,
  { target, db, schema }: Place,
): ObjectEntry[] {
  if (key === "tables") {
    return groups.tables.map((name) => ({
      key: name,
      name,
      label: name,
      args: null,
      materialized: false,
      trigger: false,
      href: tableHref(target, db, schema, name),
    }));
  }
  if (key === "views") {
    return groups.views.map((view) => ({
      key: view.name,
      name: view.name,
      label: view.name,
      args: null,
      materialized: view.materialized,
      trigger: false,
      href: viewHref(target, db, schema, view.name),
    }));
  }
  const kind = key === "procedures" ? "procedure" : "function";
  return groups[key].map((entry) => ({
    key: routineLabel(entry),
    name: entry.name,
    label: routineLabel(entry),
    args: entry.args,
    materialized: false,
    trigger: entry.trigger,
    href: routineHref(target, db, schema, { schema, kind, name: entry.name, args: entry.args }),
  }));
}
