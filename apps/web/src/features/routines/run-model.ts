import {
  M5_LIMITS,
  type RoutineDetails,
  type RoutineParam,
  type RoutineRef,
  type RoutineRunRequest,
  type RoutineValue,
  routineValueSchema,
  type TableRef,
} from "@dpilot/shared";
import { z } from "zod";

export type InputKind = "number" | "boolean" | "date" | "datetime" | "long-text" | "text";

const NUMBER_TYPES = new Set([
  "int",
  "integer",
  "smallint",
  "mediumint",
  "bigint",
  "tinyint",
  "int2",
  "int4",
  "int8",
  "serial",
  "smallserial",
  "bigserial",
  "numeric",
  "decimal",
  "dec",
  "fixed",
  "real",
  "float",
  "float4",
  "float8",
  "double",
  "double precision",
]);
const BOOLEAN_TYPES = new Set(["bool", "boolean"]);
const DATETIME_TYPES = new Set([
  "datetime",
  "timestamp",
  "timestamptz",
  "timestamp with time zone",
  "timestamp without time zone",
]);
const LONG_TEXT_TYPES = new Set(["text", "mediumtext", "longtext", "json", "jsonb", "xml"]);

/** The input a parameter of this catalog type gets; anything unfamiliar is plain text. */
export function inputKind(type: string): InputKind {
  const base = type
    .toLowerCase()
    .replace(/\([^)]*\)/g, "")
    .replace(/\b(?:unsigned|signed|zerofill)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (base.endsWith("]")) return "text";
  if (NUMBER_TYPES.has(base)) return "number";
  if (BOOLEAN_TYPES.has(base)) return "boolean";
  if (base === "date") return "date";
  if (DATETIME_TYPES.has(base)) return "datetime";
  if (LONG_TEXT_TYPES.has(base)) return "long-text";
  return "text";
}

/** One value per non-OUT parameter, in order: what the server's run request carries. */
export interface RunDraft {
  values: RoutineValue[];
}

/** A non-OUT parameter with its 1-based position among all parameters. */
export interface InputParam {
  param: RoutineParam;
  position: number;
}

export function inputParams(details: RoutineDetails): InputParam[] {
  return details.params.flatMap((param, index) =>
    param.mode === "out" ? [] : [{ param, position: index + 1 }],
  );
}

export function paramLabel(param: RoutineParam, position: number): string {
  return param.name === null || param.name === "" ? `Parameter ${position}` : param.name;
}

/** Defaults where PostgreSQL has them, empty text elsewhere; a remembered draft wins if it fits. */
export function initialDraft(
  details: RoutineDetails,
  remembered: RunDraft | null = null,
): RunDraft {
  const inputs = inputParams(details);
  if (remembered !== null && fits(inputs, remembered)) return remembered;
  return {
    values: inputs.map(({ param }) =>
      param.default === null ? { kind: "value", text: "" } : { kind: "default" },
    ),
  };
}

function fits(inputs: InputParam[], draft: RunDraft): boolean {
  return (
    draft.values.length === inputs.length &&
    draft.values.every(
      (value, i) => value.kind !== "default" || inputs[i]?.param.default !== null,
    )
  );
}

export function setValue(draft: RunDraft, index: number, value: RoutineValue): RunDraft {
  return { values: draft.values.map((current, i) => (i === index ? value : current)) };
}

const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const byteLength = (text: string) => new TextEncoder().encode(text).length;

function emptyMessage(kind: InputKind, label: string): string | null {
  switch (kind) {
    case "number":
      return `Enter a number for ${label}, or choose NULL.`;
    case "boolean":
      return `Choose true or false for ${label}, or choose NULL.`;
    case "date":
    case "datetime":
      return `Enter a date for ${label}, or choose NULL.`;
    default:
      return null;
  }
}

/** The first thing the server would refuse, said plainly; null when the draft can run. */
export function validateDraft(details: RoutineDetails, draft: RunDraft): string | null {
  const inputs = inputParams(details);
  if (draft.values.length > M5_LIMITS.params) {
    return `Dpilot runs routines with up to ${M5_LIMITS.params} parameters.`;
  }
  if (draft.values.length !== inputs.length) {
    return "The form is out of date. Reload the routine and try again.";
  }
  for (const [i, value] of draft.values.entries()) {
    const { param, position } = inputs[i] as InputParam;
    const label = paramLabel(param, position);
    if (value.kind === "default") {
      if (param.default === null) {
        return `${label} has no default value. Enter a value or choose NULL.`;
      }
      continue;
    }
    if (value.kind === "null") continue;
    if (byteLength(value.text) > M5_LIMITS.valueBytes) {
      return `The value for ${label} is over 64 KB. Shorten it.`;
    }
    const kind = inputKind(param.type);
    const text = value.text.trim();
    if (text === "") {
      const message = emptyMessage(kind, label);
      if (message !== null) return message;
      continue;
    }
    if (kind === "number" && !NUMBER.test(text)) return `Enter a number for ${label}.`;
    // A date input can only show this shape, so anything else (a remembered draft) is asked again.
    if (kind === "date" && !DATE.test(text)) return `Enter a date for ${label} as YYYY-MM-DD.`;
    if (kind === "boolean" && text !== "true" && text !== "false") {
      return `Choose true or false for ${label}.`;
    }
  }
  return namedAfterDefault(details, draft);
}

/** PostgreSQL names every argument after one left at its default, so each needs a name. */
function namedAfterDefault(details: RoutineDetails, draft: RunDraft): string | null {
  let named = false;
  let next = 0;
  for (const [index, param] of details.params.entries()) {
    if (param.mode === "out") {
      if (details.ref.kind === "function") continue;
    } else if (draft.values[next++]?.kind === "default") {
      named = true;
      continue;
    }
    if (named && (param.name === null || param.name === "")) {
      const label = `Parameter ${index + 1}`;
      return `${label} has no name, so it can't follow a parameter left at its default.`;
    }
  }
  return null;
}

/** What the preview shows, and the form it was built from. */
export interface PreviewState {
  /** What the form holds now. */
  draft: RunDraft;
  /** The (debounced) draft the preview was asked for. */
  settled: RunDraft;
  /** The statements the server built for `settled`, when it has answered. */
  statements: string[] | undefined;
  /** The statements shown are still those of an earlier draft. */
  placeholder: boolean;
  fetching: boolean;
  failed: boolean;
}

/**
 * The script Run may send: only the statement on screen, and only once it was built from what
 * the form holds now. Null while the preview is catching up, failed or invalid.
 */
export function runnableStatement(
  details: RoutineDetails,
  preview: PreviewState,
): { sql: string; statements: string[] } | null {
  const { draft, settled, statements } = preview;
  if (settled !== draft || statements === undefined) return null;
  if (preview.placeholder || preview.fetching || preview.failed) return null;
  if (validateDraft(details, settled) !== null) return null;
  return { sql: statements.join(";\n"), statements };
}

/**
 * The run of the statements on screen: the values they were built from, and the statements
 * themselves. The server rebuilds them and answers 409 `stale_design` if they differ, so a
 * routine replaced since the preview never runs a statement nobody saw.
 */
export function runRequest(
  details: RoutineDetails,
  preview: PreviewState,
  maxRows: number,
  ids: { runId: string; tab: string },
): RoutineRunRequest | null {
  const runnable = runnableStatement(details, preview);
  if (runnable === null) return null;
  const { statements } = runnable;
  return { routine: details.ref, values: preview.settled.values, statements, maxRows, ...ids };
}

/** Just the storage calls drafts need, so tests can pass a map. */
export type MemoryStorage = Pick<Storage, "getItem" | "setItem">;

function sessionStore(): MemoryStorage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    // Some browsers throw when storage is blocked.
    return null;
  }
}

export function draftKey(target: string, db: string, ref: RoutineRef): string {
  return `dpilot.run.${JSON.stringify([target, db, ref.schema, ref.kind, ref.name, ref.args])}`;
}

/** Keeps the draft for the browser session; false when storage is full or blocked. */
export function rememberDraft(
  key: string,
  draft: RunDraft,
  storage: MemoryStorage | null = sessionStore(),
): boolean {
  if (storage === null) return false;
  try {
    storage.setItem(key, JSON.stringify(draft));
    return true;
  } catch {
    return false;
  }
}

const draftSchema = z.object({ values: z.array(routineValueSchema) }).strict();

export function recallDraft(
  key: string,
  storage: MemoryStorage | null = sessionStore(),
): RunDraft | null {
  if (storage === null) return null;
  try {
    const text = storage.getItem(key);
    if (text === null) return null;
    const parsed = draftSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const quotePg = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** The statement the server runs for a refresh (`buildRefresh`), shown before it runs. */
export function refreshStatement(ref: TableRef, concurrently: boolean): string {
  const table = quotePg(ref.table);
  const name = ref.schema === null ? table : `${quotePg(ref.schema)}.${table}`;
  return `REFRESH MATERIALIZED VIEW ${concurrently ? "CONCURRENTLY " : ""}${name}`;
}
