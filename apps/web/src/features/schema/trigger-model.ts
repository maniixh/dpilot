import type { Dialect, TriggerDesign, TriggerInput } from "@dpilot/shared";

export type TriggerEvent = TriggerInput["events"][number];
export type TriggerTiming = TriggerInput["timing"];
export type TriggerLevel = TriggerInput["level"];

const MYSQL_EVENTS: readonly TriggerEvent[] = ["insert", "update", "delete"];
const POSTGRES_EVENTS: readonly TriggerEvent[] = ["insert", "update", "delete", "truncate"];

/** What a trigger can say on each engine; the form offers only these. */
export interface TriggerRules {
  events: readonly TriggerEvent[];
  multipleEvents: boolean;
  /** MySQL triggers are always per row, so the level isn't a choice there. */
  levels: readonly TriggerLevel[];
  when: boolean;
}

export function triggerRules(dialect: Dialect): TriggerRules {
  return dialect === "mysql"
    ? { events: MYSQL_EVENTS, multipleEvents: false, levels: ["row"], when: false }
    : { events: POSTGRES_EVENTS, multipleEvents: true, levels: ["row", "statement"], when: true };
}

const MYSQL_BODY = "BEGIN\n  SET NEW.column_name = 'value';\nEND";
const POSTGRES_BODY = "BEGIN\n  -- NEW and OLD hold the row\n  RETURN NEW;\nEND;";

export function newTrigger(dialect: Dialect, name = ""): TriggerInput {
  return {
    name,
    timing: "before",
    events: ["insert"],
    level: "row",
    when: null,
    body: dialect === "mysql" ? MYSQL_BODY : POSTGRES_BODY,
  };
}

export function inputOf(trigger: TriggerDesign): TriggerInput {
  const { name, timing, events, level, when, body } = trigger;
  return { name, timing, events: [...events], level, when, body };
}

const EVENT_ORDER: readonly TriggerEvent[] = POSTGRES_EVENTS;

/** Turns an event on or off, keeping the trigger within the engine's rules. */
export function toggleEvent(
  dialect: Dialect,
  trigger: TriggerInput,
  event: TriggerEvent,
): TriggerInput {
  const rules = triggerRules(dialect);
  const has = trigger.events.includes(event);
  const picked = rules.multipleEvents
    ? has
      ? trigger.events.filter((item) => item !== event)
      : EVENT_ORDER.filter((item) => item === event || trigger.events.includes(item))
    : [event];
  const level = picked.includes("truncate") ? "statement" : trigger.level;
  return { ...trigger, events: picked, level };
}

const nameLimit = (dialect: Dialect) =>
  dialect === "mysql"
    ? { text: "64 characters", exceeded: (name: string) => [...name].length > 64 }
    : { text: "63 bytes", exceeded: (name: string) => new TextEncoder().encode(name).length > 63 };

/** The same rules the server enforces, so the form can say what's wrong before a preview. */
export function validateTrigger(
  dialect: Dialect,
  trigger: TriggerInput,
  otherNames: readonly string[],
): string[] {
  const problems: string[] = [];
  const limit = nameLimit(dialect);
  if (trigger.name.trim() === "") problems.push("A trigger needs a name.");
  else if (limit.exceeded(trigger.name)) problems.push(`The name is longer than ${limit.text}.`);
  else if (otherNames.includes(trigger.name)) {
    problems.push(`A trigger named ${trigger.name} already exists.`);
  }
  if (trigger.events.length === 0) problems.push("Pick at least one event.");
  if (dialect === "mysql") {
    if (trigger.events.length > 1) problems.push("A MySQL trigger fires on exactly one event.");
    if (trigger.when !== null && trigger.when.trim() !== "") {
      problems.push("MySQL triggers have no WHEN condition; use IF inside the body.");
    }
  } else if (trigger.events.includes("truncate") && trigger.level !== "statement") {
    problems.push("A TRUNCATE trigger must be FOR EACH STATEMENT.");
  }
  if (trigger.body.trim() === "") problems.push("A trigger needs a body.");
  return problems;
}

/** Whether the form differs from the trigger it started from (always true for a new one). */
export function triggerChanged(original: TriggerDesign | null, trigger: TriggerInput): boolean {
  if (original === null) return true;
  const was = inputOf(original);
  return (
    was.name !== trigger.name ||
    was.timing !== trigger.timing ||
    was.level !== trigger.level ||
    was.events.join() !== trigger.events.join() ||
    (was.when ?? "") !== (trigger.when ?? "") ||
    was.body !== trigger.body
  );
}

const TIMING_LABEL: Record<TriggerTiming, string> = {
  before: "Before",
  after: "After",
  instead_of: "Instead of",
};

export const timingLabel = (timing: TriggerTiming): string => TIMING_LABEL[timing];

export function describeTrigger(trigger: TriggerInput): string {
  const events = trigger.events.map((event) => event.toUpperCase()).join(" or ");
  const level = trigger.level === "row" ? "each row" : "each statement";
  return `${TIMING_LABEL[trigger.timing]} ${events}, for ${level}`;
}
