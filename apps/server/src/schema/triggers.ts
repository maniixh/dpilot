import { createHash } from "node:crypto";
import type {
  Dialect,
  SchemaPreview,
  TableRef,
  TriggerDesign,
  TriggerInput,
  TriggerOpRequest,
} from "@dpilot/shared";
import { qualified, quoteIdent } from "../engines/dialect.ts";
import { identifierTooLong } from "./design-diff.ts";
import { SchemaError } from "./types.ts";

/** Marks a function Dpilot created for a trigger; only such functions are ever dropped. */
export const MANAGED_FUNCTION_COMMENT = "dpilot:trigger";

export interface TriggerContext {
  /** The table, already resolved for the dialect (MySQL: no schema; Postgres: a schema). */
  ref: TableRef;
  /** Every trigger currently on the table. */
  triggers: readonly TriggerDesign[];
  /** Whether a trigger on any other table (or this one) still uses the target's function. */
  functionInUse: boolean;
  /** Names of Dpilot-style functions already in the table's schema; never reused or replaced. */
  takenFunctions: ReadonlySet<string>;
}

const EVENT_ORDER = ["insert", "update", "delete", "truncate"] as const;
const TIMINGS = { before: "BEFORE", after: "AFTER", instead_of: "INSTEAD OF" } as const;

export function managedFunctionName(schema: string, table: string, trigger: string): string {
  const hash = createHash("sha256").update(`${schema}.${table}.${trigger}`).digest("hex");
  return `dpilot_trg_${hash.slice(0, 8)}`;
}

function invalid(message: string): SchemaError {
  return new SchemaError("invalid_request", message);
}

function checkName(dialect: Dialect, name: string): void {
  if (name.trim() === "") throw invalid("A trigger needs a name.");
  if (identifierTooLong(dialect, name)) throw invalid(`The name ${name} is too long.`);
}

function sortedEvents(events: TriggerInput["events"]): TriggerInput["events"] {
  return EVENT_ORDER.filter((event) => events.includes(event));
}

/** MySQL sends the body as one statement, so trailing semicolons would be a syntax error. */
function bodyText(dialect: Dialect, body: string): string {
  const trimmed = dialect === "mysql" ? body.trim().replace(/[\s;]+$/, "") : body.trim();
  if (trimmed === "") throw invalid("A trigger needs a body.");
  return trimmed;
}

function checkDefinition(dialect: Dialect, trigger: TriggerInput): void {
  checkName(dialect, trigger.name);
  if (trigger.timing === "instead_of") {
    throw invalid("INSTEAD OF triggers are for views, and only tables are designed here.");
  }
  if (dialect === "mysql") {
    if (trigger.events.length !== 1 || trigger.events.includes("truncate")) {
      throw invalid("A MySQL trigger fires on exactly one of INSERT, UPDATE or DELETE.");
    }
    if (trigger.level !== "row") throw invalid("MySQL triggers are always FOR EACH ROW.");
    if (trigger.when !== null && trigger.when.trim() !== "") {
      throw invalid("MySQL triggers have no WHEN condition; use IF inside the body.");
    }
  } else if (trigger.events.includes("truncate") && trigger.level !== "statement") {
    throw invalid("A TRUNCATE trigger must be FOR EACH STATEMENT.");
  }
}

function existingTrigger(request: TriggerOpRequest, context: TriggerContext): TriggerDesign | null {
  const taken = (name: string) => context.triggers.find((item) => item.name === name);
  if (request.op === "create") {
    if (request.version !== null) throw invalid("A new trigger has no version.");
    if (taken(request.trigger.name)) {
      throw invalid(`A trigger named ${request.trigger.name} already exists.`);
    }
    return null;
  }
  const name = request.originalName ?? request.trigger.name;
  const found = taken(name);
  if (!found) throw new SchemaError("not_found", `Trigger ${name} doesn't exist.`);
  if (request.version === null) {
    throw invalid("An existing trigger needs the version it was read at.");
  }
  if (found.version !== request.version) {
    throw new SchemaError(
      "stale_design",
      "The trigger changed since it was opened. Reload it, then make your changes again.",
    );
  }
  if (request.op === "replace" && request.trigger.name !== name && taken(request.trigger.name)) {
    throw invalid(`A trigger named ${request.trigger.name} already exists.`);
  }
  return found;
}

/** The trigger that fires right after `old` on the same timing and event, if the op keeps both. */
function nextSibling(
  triggers: readonly TriggerDesign[],
  old: TriggerDesign,
  trigger: TriggerInput,
): string | null {
  const [event] = trigger.events;
  if (old.timing !== trigger.timing || old.events[0] !== event) return null;
  const same = triggers.filter((item) => item.timing === old.timing && item.events[0] === event);
  const index = same.findIndex((item) => item.name === old.name);
  return same[index + 1]?.name ?? null;
}

function mysqlCreate(ref: TableRef, trigger: TriggerInput, precedes: string | null): string {
  const timing = TIMINGS[trigger.timing];
  const event = (trigger.events[0] ?? "insert").toUpperCase();
  const name = quoteIdent("mysql", trigger.name);
  const body = bodyText("mysql", trigger.body);
  const order = precedes === null ? "" : ` PRECEDES ${quoteIdent("mysql", precedes)}`;
  return `CREATE TRIGGER ${name} ${timing} ${event} ON ${qualified("mysql", ref)} FOR EACH ROW${order} ${body}`;
}

/** A tag the body doesn't contain, so the body can't end its own quoting early. */
function dollarTag(body: string): string {
  let tag = "dpilot_body";
  for (let n = 1; body.includes(`$${tag}`); n++) tag = `dpilot_body_${n}`;
  return `$${tag}$`;
}

function functionName(ref: TableRef, name: string): string {
  const schema = ref.schema ?? "public";
  return `${quoteIdent("postgres", schema)}.${quoteIdent("postgres", name)}()`;
}

/** The hash name, or the first numbered variant of it that no function in the schema uses. */
function freshFunctionName(
  schema: string,
  table: string,
  name: string,
  taken: ReadonlySet<string>,
) {
  const base = managedFunctionName(schema, table, name);
  let candidate = base;
  for (let n = 1; taken.has(candidate); n++) candidate = `${base}_${n}`;
  return candidate;
}

function postgresFunction(ref: TableRef, name: string, body: string, replace: boolean): string[] {
  const text = bodyText("postgres", body);
  const tag = dollarTag(text);
  const target = functionName(ref, name);
  return [
    `CREATE${replace ? " OR REPLACE" : ""} FUNCTION ${target} RETURNS trigger LANGUAGE plpgsql ` +
      `AS ${tag}${text}${tag}`,
    `COMMENT ON FUNCTION ${target} IS '${MANAGED_FUNCTION_COMMENT}'`,
  ];
}

function postgresTrigger(ref: TableRef, trigger: TriggerInput, fn: string): string {
  const events = sortedEvents(trigger.events).map((event) => event.toUpperCase());
  const level = trigger.level === "row" ? "ROW" : "STATEMENT";
  const when = trigger.when?.trim() ? ` WHEN (${trigger.when.trim()})` : "";
  return (
    `CREATE TRIGGER ${quoteIdent("postgres", trigger.name)} ${TIMINGS[trigger.timing]} ` +
    `${events.join(" OR ")} ON ${qualified("postgres", ref)} FOR EACH ${level}${when} ` +
    `EXECUTE FUNCTION ${functionName(ref, fn)}`
  );
}

function postgresDrop(ref: TableRef, old: TriggerDesign, dropFunction: boolean): string[] {
  const statements = [
    `DROP TRIGGER ${quoteIdent("postgres", old.name)} ON ${qualified("postgres", ref)}`,
  ];
  if (dropFunction && old.managed && old.functionName !== null) {
    statements.push(`DROP FUNCTION ${functionName(ref, old.functionName)}`);
  }
  return statements;
}

function requireReplaceable(old: TriggerDesign): void {
  if (old.editable) return;
  throw new SchemaError(
    "unsupported",
    old.reason ?? `Trigger ${old.name} can't be changed here; drop it and create it again.`,
    null,
    null,
    old.reason,
  );
}

function build(
  dialect: Dialect,
  request: TriggerOpRequest,
  context: TriggerContext,
  old: TriggerDesign | null,
): { statements: string[]; warnings: string[] } {
  const { trigger } = request;
  const { ref } = context;
  if (dialect === "mysql") {
    if (old === null) return { statements: [mysqlCreate(ref, trigger, null)], warnings: [] };
    const drop = `DROP TRIGGER ${quoteIdent("mysql", old.name)}`;
    if (request.op === "drop") return { statements: [drop], warnings: [] };
    return {
      statements: [drop, mysqlCreate(ref, trigger, nextSibling(context.triggers, old, trigger))],
      warnings: [
        "MySQL can't change a trigger in place. If the new definition fails, the old trigger is already gone.",
      ],
    };
  }
  const schema = ref.schema ?? "public";
  if (old === null) {
    const fn = freshFunctionName(schema, ref.table, trigger.name, context.takenFunctions);
    return {
      statements: [
        ...postgresFunction(ref, fn, trigger.body, false),
        postgresTrigger(ref, trigger, fn),
      ],
      warnings: [],
    };
  }
  if (request.op === "drop") {
    return { statements: postgresDrop(ref, old, !context.functionInUse), warnings: [] };
  }
  const renamed = trigger.name !== old.name;
  // A function other triggers share is never rewritten; this trigger moves to a fresh one.
  const inPlace = !renamed && !context.functionInUse && old.functionName !== null;
  const fn =
    inPlace && old.functionName !== null
      ? old.functionName
      : freshFunctionName(
          schema,
          ref.table,
          trigger.name,
          new Set([...context.takenFunctions, old.functionName ?? ""]),
        );
  return {
    statements: [
      ...postgresDrop(ref, old, renamed && !context.functionInUse),
      ...postgresFunction(ref, fn, trigger.body, inPlace),
      postgresTrigger(ref, trigger, fn),
    ],
    warnings: [],
  };
}

/** Create, replace or drop one trigger; everything structural is validated and quoted here. */
export function buildTrigger(
  dialect: Dialect,
  request: TriggerOpRequest,
  context: TriggerContext,
): SchemaPreview {
  const trigger = { ...request.trigger, events: sortedEvents(request.trigger.events) };
  const checked = { ...request, trigger };
  if (request.op === "drop") checkName(dialect, request.originalName ?? trigger.name);
  else checkDefinition(dialect, trigger);
  const old = existingTrigger(checked, context);
  if (request.op === "replace" && old !== null) requireReplaceable(old);
  const { statements, warnings } = build(dialect, checked, context, old);
  const reason =
    request.op === "drop"
      ? `Dropping trigger ${old?.name ?? trigger.name} removes it.`
      : request.op === "replace"
        ? `Replacing trigger ${old?.name ?? trigger.name} drops the existing definition.`
        : null;
  return {
    statements,
    warnings,
    destructive: reason !== null,
    destructiveReasons: reason === null ? [] : [reason],
  };
}
