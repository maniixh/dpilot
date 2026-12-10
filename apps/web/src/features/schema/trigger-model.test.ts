import { describe, expect, test } from "bun:test";
import type { TriggerDesign } from "@dpilot/shared";
import {
  describeTrigger,
  newTrigger,
  toggleEvent,
  triggerChanged,
  triggerRules,
  validateTrigger,
} from "./trigger-model.ts";

const design: TriggerDesign = {
  ...newTrigger("postgres", "audit"),
  functionName: "dpilot_trg_1",
  managed: true,
  editable: true,
  reason: null,
  version: "v1",
};

describe("trigger rules", () => {
  test("MySQL allows one event, row level and no WHEN", () => {
    const rules = triggerRules("mysql");
    expect(rules.events).toEqual(["insert", "update", "delete"]);
    expect(rules.multipleEvents).toBe(false);
    expect(rules.levels).toEqual(["row"]);
    expect(rules.when).toBe(false);
  });

  test("MySQL picking an event replaces the previous one", () => {
    const picked = toggleEvent("mysql", newTrigger("mysql", "t"), "delete");
    expect(picked.events).toEqual(["delete"]);
  });

  test("Postgres events combine in a stable order and can be turned off", () => {
    let trigger = toggleEvent("postgres", newTrigger("postgres", "t"), "delete");
    trigger = toggleEvent("postgres", trigger, "update");
    expect(trigger.events).toEqual(["insert", "update", "delete"]);
    expect(toggleEvent("postgres", trigger, "insert").events).toEqual(["update", "delete"]);
  });

  test("Postgres truncate forces statement level", () => {
    const trigger = toggleEvent("postgres", newTrigger("postgres", "t"), "truncate");
    expect(trigger.level).toBe("statement");
  });
});

describe("validateTrigger", () => {
  test("a fresh MySQL trigger with a name is valid", () => {
    expect(validateTrigger("mysql", newTrigger("mysql", "bi"), [])).toEqual([]);
  });

  test("reports an empty name, a duplicate and a missing body", () => {
    const empty = { ...newTrigger("postgres", " "), body: " " };
    expect(validateTrigger("postgres", empty, [])).toEqual([
      "A trigger needs a name.",
      "A trigger needs a body.",
    ]);
    expect(validateTrigger("postgres", newTrigger("postgres", "a"), ["a"])).toEqual([
      "A trigger named a already exists.",
    ]);
  });

  test("applies each engine's name length", () => {
    const long = newTrigger("mysql", "é".repeat(64));
    expect(validateTrigger("mysql", long, [])).toEqual([]);
    expect(validateTrigger("postgres", { ...long, name: "é".repeat(32) }, [])).toHaveLength(1);
  });

  test("MySQL rejects a WHEN condition", () => {
    const withWhen = { ...newTrigger("mysql", "t"), when: "NEW.a > 1" };
    expect(validateTrigger("mysql", withWhen, [])).toHaveLength(1);
  });

  test("Postgres truncate needs statement level", () => {
    const bad = { ...newTrigger("postgres", "t"), events: ["truncate" as const] };
    expect(validateTrigger("postgres", bad, [])).toEqual([
      "A TRUNCATE trigger must be FOR EACH STATEMENT.",
    ]);
  });

  test("an empty event list is reported", () => {
    const none = { ...newTrigger("postgres", "t"), events: [] };
    expect(validateTrigger("postgres", none, [])).toContain("Pick at least one event.");
  });
});

describe("triggerChanged and describeTrigger", () => {
  test("an untouched form isn't a change, a new one is", () => {
    expect(triggerChanged(design, { ...design })).toBe(false);
    expect(triggerChanged(design, { ...design, body: "x" })).toBe(true);
    expect(triggerChanged(null, newTrigger("mysql", "t"))).toBe(true);
  });

  test("describes timing, events and level", () => {
    const trigger = {
      ...newTrigger("postgres", "t"),
      events: ["insert" as const, "update" as const],
    };
    expect(describeTrigger(trigger)).toBe("Before INSERT or UPDATE, for each row");
  });
});
