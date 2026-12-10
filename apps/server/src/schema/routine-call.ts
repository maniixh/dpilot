import type { RoutineDetails, RoutineParam, RoutineValue, TableRef } from "@dpilot/shared";
import { M5_LIMITS } from "@dpilot/shared";
import { qualified, quoteIdent } from "../engines/dialect.ts";
import { type LiteralMode, quoteLiteral } from "./literals.ts";
import { SchemaError } from "./types.ts";

export interface RoutineCallContext {
  literal: LiteralMode;
  /** The MySQL database that qualifies the routine name. */
  db: string;
}

function invalid(message: string): SchemaError {
  return new SchemaError("invalid_request", message);
}

const IDENT = '(?:[a-z_][a-z0-9_$]*|"(?:[^"]|"")+")';
const NAME = String.raw`${IDENT}(?:\.${IDENT})?`;
const WORDS = "(?: (?:varying|precision|with|without|time|zone))*";
const TYPMOD = String.raw`\(\d+(?:, ?\d+)?\)`;
const ARRAYS = String.raw`(?:\[\d*\])*`;
const TYPE = new RegExp(`^${NAME}(?:${TYPMOD}${WORDS}|${WORDS}(?:${TYPMOD})?)${ARRAYS}$`);

/** Parameter types are `format_type` output; only that shape is cast as written. */
function castType(type: string): string {
  if (!TYPE.test(type)) {
    throw invalid(`Dpilot can't call a routine with parameter type ${type}.`);
  }
  return type;
}

function checkCount(details: RoutineDetails, values: RoutineValue[]): void {
  const expected = details.params.filter((param) => param.mode !== "out").length;
  if (values.length > M5_LIMITS.params) {
    throw invalid(`A routine run takes at most ${M5_LIMITS.params} values`);
  }
  if (values.length !== expected) {
    throw invalid(`Expected ${expected} values but got ${values.length}`);
  }
}

function buildMysql(details: RoutineDetails, values: RoutineValue[], ctx: RoutineCallContext) {
  const literal = (value: RoutineValue): string => {
    if (value.kind === "default") throw invalid("MySQL routines have no default values to use");
    return value.kind === "null" ? "NULL" : quoteLiteral(ctx.literal, value.text);
  };
  const name = `${quoteIdent("mysql", ctx.db)}.${quoteIdent("mysql", details.ref.name)}`;
  if (details.ref.kind === "function") {
    const args = values.map(literal).join(", ");
    return [`SELECT ${name}(${args}) AS ${quoteIdent("mysql", "result")}`];
  }

  const sets: string[] = [];
  const args: string[] = [];
  const outs: { variable: string; label: string }[] = [];
  let next = 0;
  details.params.forEach((param, position) => {
    if (param.mode === "in") {
      args.push(literal(values[next++] as RoutineValue));
      return;
    }
    const variable = `@dpilot_out_${outs.length + 1}`;
    outs.push({ variable, label: param.name ?? `out${position + 1}` });
    if (param.mode === "inout") {
      sets.push(`SET ${variable} = ${literal(values[next++] as RoutineValue)}`);
    }
    args.push(variable);
  });
  const call = `CALL ${name}(${args.join(", ")})`;
  if (outs.length === 0) return [call];
  const select = outs
    .map((out) => `${out.variable} AS ${quoteIdent("mysql", out.label)}`)
    .join(", ");
  return [...sets, call, `SELECT ${select}`];
}

function buildPostgres(details: RoutineDetails, values: RoutineValue[], ctx: RoutineCallContext) {
  const isFunction = details.ref.kind === "function";
  const castValue = (param: RoutineParam, value: RoutineValue): string => {
    const type = castType(param.type);
    if (value.kind !== "value") return `NULL::${type}`;
    return `${quoteLiteral(ctx.literal, value.text)}::${type}`;
  };

  const args: string[] = [];
  let named = false;
  let next = 0;
  for (const param of details.params) {
    if (param.mode === "out") {
      if (isFunction) continue;
      args.push(withName(param, `NULL::${castType(param.type)}`, named));
      continue;
    }
    const value = values[next++] as RoutineValue;
    if (value.kind === "default") {
      if (param.default === null) {
        throw invalid(`Parameter ${param.name ?? next} has no default value`);
      }
      named = true;
      continue;
    }
    // The array goes to the variadic parameter as a whole, with or without its name.
    const written = withName(param, castValue(param, value), named);
    args.push(param.mode === "variadic" ? `VARIADIC ${written}` : written);
  }

  const name = routineName(details);
  const list = args.join(", ");
  if (!isFunction) return [`CALL ${name}(${list})`];
  if (details.returnsSet || details.returnColumns !== null) {
    return [`SELECT * FROM ${name}(${list})`];
  }
  return [`SELECT ${name}(${list}) AS result`];
}

function withName(param: RoutineParam, text: string, named: boolean): string {
  if (!named) return text;
  if (param.name === null || param.name === "") {
    throw invalid("A parameter without a name can't follow a default value");
  }
  return `${quoteIdent("postgres", param.name)} => ${text}`;
}

function routineName(details: RoutineDetails): string {
  const name = quoteIdent("postgres", details.ref.name);
  if (details.ref.schema === null) return name;
  return `${quoteIdent("postgres", details.ref.schema)}.${name}`;
}

/** The statements that call a routine with these values, in the order they run. */
export function buildRoutineCall(
  details: RoutineDetails,
  values: RoutineValue[],
  ctx: RoutineCallContext,
): string[] {
  checkCount(details, values);
  return ctx.literal.dialect === "mysql"
    ? buildMysql(details, values, ctx)
    : buildPostgres(details, values, ctx);
}

/** Materialized views exist only on PostgreSQL. */
export function buildRefresh(ref: TableRef, concurrently: boolean): string {
  const option = concurrently ? "CONCURRENTLY " : "";
  return `REFRESH MATERIALIZED VIEW ${option}${qualified("postgres", ref)}`;
}
