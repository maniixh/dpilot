import type { ColumnDesign, DefaultValue, IndexPart } from "@dpilot/shared";

/** Rows for a read-only textarea: the text's height, capped so long scripts scroll. */
export const textRows = (text: string, max: number): number =>
  Math.max(3, Math.min(max, text.split("\n").length));

export function describeDefault(value: DefaultValue): string {
  switch (value.kind) {
    case "none":
      return "—";
    case "null":
      return "NULL";
    case "literal":
      return `'${value.text}'`;
    case "expression":
      return value.sql;
  }
}

export function describeIndexPart(part: IndexPart): string {
  if ("expression" in part) return `(${part.expression})`;
  const length = part.length === null ? "" : `(${part.length})`;
  return `${part.column}${length}${part.direction === "desc" ? " desc" : ""}`;
}

export const describeAction = (action: string): string => action.replaceAll("_", " ");

/** The less common column attributes, as short labels for one table cell. */
export function describeExtras(
  column: Pick<
    ColumnDesign,
    "autoIncrement" | "generated" | "onUpdate" | "collation" | "invisible"
  >,
): string[] {
  const extras: string[] = [];
  if (column.autoIncrement !== "none") extras.push(column.autoIncrement.replaceAll("_", " "));
  if (column.generated !== null) {
    extras.push(`${column.generated.kind} generated: ${column.generated.expression}`);
  }
  if (column.onUpdate !== null) extras.push(`on update ${column.onUpdate}`);
  if (column.collation !== null) extras.push(`collate ${column.collation}`);
  if (column.invisible) extras.push("invisible");
  return extras;
}
