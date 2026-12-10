import type { Dialect } from "@dpilot/shared";
import { parseType } from "./type-grammar.ts";

interface TypeShape {
  name: string;
  args: number[];
  modifiers: string;
  unsigned: boolean;
}

type Family = "integer" | "numeric" | "character" | "varying" | "binary" | "varbinary";

const NO_USER_TYPES: ReadonlySet<string> = new Set();

const INTEGER_RANK: Record<Dialect, readonly string[]> = {
  mysql: ["tinyint", "smallint", "mediumint", "int", "bigint"],
  postgres: ["smallint", "integer", "bigint"],
};

const INTEGER_ALIASES: Record<Dialect, Record<string, string>> = {
  mysql: { integer: "int" },
  postgres: { int: "integer", int2: "smallint", int4: "integer", int8: "bigint" },
};

const FAMILIES: Record<string, Family> = {
  decimal: "numeric",
  dec: "numeric",
  numeric: "numeric",
  fixed: "numeric",
  char: "character",
  character: "character",
  bpchar: "character",
  varchar: "varying",
  "character varying": "varying",
  binary: "binary",
  varbinary: "varbinary",
};

const MYSQL_DEFAULT_PRECISION = 10;

const MODIFIER = / (?:unsigned|zerofill|character set \w+|with(?:out)? time zone)|\[\]/g;

function shapeOf(dialect: Dialect, text: string): TypeShape | null {
  const parsed = parseType(dialect, text, NO_USER_TYPES);
  if (!parsed.ok) return null;
  const modifiers: string[] = parsed.canonical.match(MODIFIER) ?? [];
  const head = parsed.canonical.replace(MODIFIER, "");
  const match = /^([a-z0-9 ]+?)(?:\(([\d,]+)\))?$/.exec(head);
  if (!match) return null;
  return {
    name: match[1] ?? "",
    args: (match[2] ?? "").split(",").filter(Boolean).map(Number),
    modifiers: modifiers.filter((word) => word !== " unsigned").join(""),
    unsigned: modifiers.includes(" unsigned"),
  };
}
function integerRank(dialect: Dialect, name: string): number {
  return INTEGER_RANK[dialect].indexOf(INTEGER_ALIASES[dialect][name] ?? name);
}

function integerWidens(dialect: Dialect, before: TypeShape, after: TypeShape): boolean {
  const from = integerRank(dialect, before.name);
  const to = integerRank(dialect, after.name);
  if (from < 0 || to < 0 || before.modifiers !== after.modifiers) return false;
  if (before.unsigned === after.unsigned) return to >= from;
  return before.unsigned && !after.unsigned && to > from;
}

function numericPair(dialect: Dialect, shape: TypeShape): [number, number] | null {
  const [precision, scale = 0] = shape.args;
  if (precision !== undefined) return [precision, scale];
  return dialect === "mysql" ? [MYSQL_DEFAULT_PRECISION, 0] : null;
}

function numericWidens(dialect: Dialect, before: TypeShape, after: TypeShape): boolean {
  const from = numericPair(dialect, before);
  const to = numericPair(dialect, after);
  if (before.modifiers !== after.modifiers || before.unsigned !== after.unsigned) return false;
  if (from === null || to === null) return false;
  const [precision, scale] = from;
  const [widerPrecision, widerScale] = to;
  return widerScale >= scale && widerPrecision - widerScale >= precision - scale;
}

function lengthOf(family: Family, shape: TypeShape): number | null {
  const [length] = shape.args;
  if (length !== undefined) return length;
  return family === "character" || family === "binary" ? 1 : null;
}

function lengthWidens(family: Family, before: TypeShape, after: TypeShape): boolean {
  if (before.modifiers !== after.modifiers) return false;
  const from = lengthOf(family, before);
  const to = lengthOf(family, after);
  if (to === null) return true;
  return from !== null && to >= from;
}

/** True when every value that fits the old column type fits the new one unchanged. */
export function isLosslessWidening(dialect: Dialect, from: string, to: string): boolean {
  const before = shapeOf(dialect, from);
  const after = shapeOf(dialect, to);
  if (before === null || after === null) return false;
  if (integerRank(dialect, before.name) >= 0) return integerWidens(dialect, before, after);
  const family = FAMILIES[before.name];
  if (family === undefined || family !== FAMILIES[after.name]) return false;
  return family === "numeric"
    ? numericWidens(dialect, before, after)
    : lengthWidens(family, before, after);
}
