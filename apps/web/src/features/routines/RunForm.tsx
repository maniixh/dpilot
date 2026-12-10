import type {
  Dialect,
  RoutineDetails,
  RoutineParam,
  RoutineStatementRequest,
  RoutineValue,
} from "@dpilot/shared";
import { useEffect, useId, useMemo, useState } from "react";
import { useRoutineRun, useRoutineStatement } from "../../api/definitions.ts";
import { buttonClass } from "../../ui/button.ts";
import { inputClass } from "../../ui/form.tsx";
import { ErrorLine } from "../explorer/ServerOverview.tsx";
import { Results } from "../sql/Results.tsx";
import {
  draftKey,
  initialDraft,
  type InputKind,
  inputKind,
  inputParams,
  type PreviewState,
  paramLabel,
  type RunDraft,
  recallDraft,
  rememberDraft,
  runnableStatement,
  runRequest,
  setValue,
  validateDraft,
} from "./run-model.ts";
import { useScreenRun } from "./use-screen-run.ts";

const PREVIEW_DELAY_MS = 300;
/** M3's cap for a run. */
const MAX_ROWS = 10_000;
const NEVER_HIGHLIGHT = () => false;
const IGNORE_HIGHLIGHT = () => undefined;

const MODE_LABELS: Record<RoutineParam["mode"], string> = {
  in: "IN",
  out: "OUT",
  inout: "INOUT",
  variadic: "VARIADIC",
};

interface RunFormProps {
  target: string;
  db: string;
  dialect: Dialect;
  details: RoutineDetails;
  readOnly: boolean;
}

function useDebounced<T>(value: T, delayMs: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return settled;
}

export function RunForm({ target, db, dialect, details, readOnly }: RunFormProps) {
  const key = draftKey(target, db, details.ref);
  const [draft, setDraft] = useState<RunDraft>(() => initialDraft(details, recallDraft(key)));
  // What each input last held, so turning NULL or the default off brings the text back.
  const [texts, setTexts] = useState<string[]>(() =>
    draft.values.map((value) => (value.kind === "value" ? value.text : "")),
  );
  const run = useRoutineRun(target, db);
  const screen = useScreenRun(target, db, MAX_ROWS);
  const isProcedure = details.ref.kind === "procedure";
  const refused = readOnly && isProcedure;

  useEffect(() => {
    rememberDraft(key, draft);
  }, [key, draft]);

  const problem = validateDraft(details, draft);
  const settled = useDebounced(draft, PREVIEW_DELAY_MS);
  const request = useMemo<RoutineStatementRequest | null>(
    () =>
      validateDraft(details, settled) === null
        ? { routine: details.ref, values: settled.values }
        : null,
    [details, settled],
  );
  const statement = useRoutineStatement(target, db, request);
  const sql = request === null ? null : (statement.data?.statements.join(";\n") ?? null);
  // Run sends only the statement on screen, so it waits until that matches the form.
  const preview: PreviewState = {
    draft,
    settled,
    statements: request === null ? undefined : statement.data?.statements,
    placeholder: statement.isPlaceholderData,
    fetching: statement.isFetching,
    failed: statement.isError,
  };
  const runnable = runnableStatement(details, preview);
  const canRun = runnable !== null && !refused && !screen.busy;
  const inputs = inputParams(details);

  function change(index: number, value: RoutineValue) {
    setDraft((current) => setValue(current, index, value));
  }

  function changeText(index: number, text: string) {
    setTexts((current) => current.map((old, i) => (i === index ? text : old)));
    change(index, { kind: "value", text });
  }

  function toggle(index: number, kind: "null" | "default", on: boolean) {
    change(index, on ? { kind } : { kind: "value", text: texts[index] ?? "" });
  }

  function start() {
    if (runnable === null || refused || screen.busy) return;
    // The shown statements go with their values. If the routine changed since, the server
    // answers 409 and the run hook refetches the routine and its statement.
    screen.start(runnable.sql, async (ids) => {
      const body = runRequest(details, preview, MAX_ROWS, ids);
      if (body === null) throw new Error("The statement changed. Review it and run again.");
      return run.mutateAsync(body);
    });
  }

  let next = 0;
  return (
    <div className="flex flex-col gap-6">
      {refused ? (
        <p role="status" className="border-l-2 border-flag pl-4">
          <span className="font-medium">Read-only connection.</span> Dpilot doesn't run procedures
          here: a procedure can commit or change the schema, which a rolled-back transaction can't
          undo. Use a connection that isn't read-only to run it.
        </p>
      ) : (
        readOnly && (
          <p role="status" className="border-l-2 border-flag pl-4">
            <span className="font-medium">Read-only connection.</span> The function runs in a
            transaction Dpilot rolls back, so anything it writes is undone.
          </p>
        )
      )}

      <section aria-label="Parameters" className="flex flex-col">
        <h2 className="border-b border-rule pb-2 text-lg font-semibold">Parameters</h2>
        {details.params.length === 0 ? (
          <p className="py-3 text-slate">
            This {details.ref.kind} takes no parameters. Run calls it as it is.
          </p>
        ) : (
          <ul className="divide-y divide-rule">
            {details.params.map((param, index) => {
              const position = index + 1;
              if (param.mode === "out") {
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the list is fixed per routine
                  <li key={index} className="grid gap-3 py-3 sm:grid-cols-[16rem_1fr]">
                    <ParamName param={param} position={position} />
                    <p className="text-slate">Returned by the run. Nothing to enter.</p>
                  </li>
                );
              }
              const at = next++;
              const value = draft.values[at] ?? { kind: "value", text: "" };
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: the list is fixed per routine
                <li key={index} className="py-3">
                  <ParamInput
                    param={param}
                    position={position}
                    value={value}
                    text={texts[at] ?? ""}
                    disabled={screen.busy}
                    onText={(text) => changeText(at, text)}
                    onToggle={(kind, on) => toggle(at, kind, on)}
                  />
                </li>
              );
            })}
          </ul>
        )}
        {inputs.length > 0 && inputs.length !== details.params.length && (
          <p className="pt-2 text-sm text-slate">
            OUT values come back as the last result after the run.
          </p>
        )}
      </section>

      <section aria-label="Statement" className="flex flex-col gap-2">
        <h2 className="text-lg font-semibold">Statement</h2>
        {problem !== null ? (
          <p className="border-l-2 border-flag pl-4">{problem}</p>
        ) : statement.isError && request !== null ? (
          <ErrorLine error={statement.error} onRetry={() => void statement.refetch()} />
        ) : sql === null ? (
          <p className="text-slate">Building the statement…</p>
        ) : (
          <pre
            className={`overflow-x-auto rounded-md border border-rule bg-white px-3 py-2 font-mono text-sm whitespace-pre-wrap break-all ${
              statement.isPlaceholderData || settled !== draft ? "text-slate" : ""
            }`}
          >
            {sql}
          </pre>
        )}
      </section>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={start}
          disabled={!canRun}
          className={buttonClass.primary}
        >
          Run
        </button>
        {screen.busy && (
          <button
            type="button"
            aria-keyshortcuts="Escape"
            onClick={() => void screen.cancel()}
            className={buttonClass.danger}
          >
            {screen.phase.phase === "running" && screen.phase.cancelling
              ? "Cancelling…"
              : "Cancel"}
          </button>
        )}
        <span className="text-sm text-slate">
          Runs exactly the statement above. Esc cancels while it runs.
        </span>
      </div>
      {screen.cancelFailed && (
        <p role="alert" className="border-l-2 border-down pl-4">
          Dpilot couldn't cancel this run. Try Cancel again.
        </p>
      )}

      <Results
        phase={screen.phase}
        dialect={dialect}
        shortcutHint="Esc cancels a run."
        highlightable={NEVER_HIGHLIGHT}
        onHighlight={IGNORE_HIGHLIGHT}
      />
    </div>
  );
}

function ParamName({ param, position }: { param: RoutineParam; position: number }) {
  return (
    <div className="flex flex-col">
      <span className="font-mono text-sm font-medium break-all">
        {paramLabel(param, position)}
      </span>
      <span className="font-mono text-xs text-slate">
        {MODE_LABELS[param.mode]} · {param.type}
      </span>
    </div>
  );
}

const PLACEHOLDERS: Partial<Record<InputKind, string>> = {
  number: "42",
  datetime: "2026-12-06 14:30:00",
};

function ParamInput(props: {
  param: RoutineParam;
  position: number;
  value: RoutineValue;
  text: string;
  disabled: boolean;
  onText: (text: string) => void;
  onToggle: (kind: "null" | "default", on: boolean) => void;
}) {
  const { param, position, value, text, disabled } = props;
  const id = useId();
  const kind = inputKind(param.type);
  const off = disabled || value.kind !== "value";
  const shown = value.kind === "value" ? value.text : text;
  const common = {
    id,
    disabled: off,
    value: shown,
    className: `${inputClass} font-mono text-sm`,
  };

  return (
    <div className="grid gap-3 sm:grid-cols-[16rem_1fr]">
      <label htmlFor={id}>
        <ParamName param={param} position={position} />
      </label>
      <div className="flex flex-col gap-2">
        {kind === "boolean" ? (
          <select {...common} onChange={(event) => props.onText(event.target.value)}>
            <option value="">Choose…</option>
            <option value="true">true</option>
            <option value="false">false</option>
          </select>
        ) : kind === "long-text" ? (
          <textarea {...common} rows={3} onChange={(event) => props.onText(event.target.value)} />
        ) : (
          <input
            {...common}
            type={kind === "date" ? "date" : "text"}
            inputMode={kind === "number" ? "decimal" : undefined}
            placeholder={off ? undefined : PLACEHOLDERS[kind]}
            spellCheck={false}
            onChange={(event) => props.onText(event.target.value)}
          />
        )}
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={value.kind === "null"}
              disabled={disabled}
              onChange={(event) => props.onToggle("null", event.target.checked)}
            />
            NULL
          </label>
          {param.default !== null && (
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={value.kind === "default"}
                disabled={disabled}
                onChange={(event) => props.onToggle("default", event.target.checked)}
              />
              Use default <code className="font-mono text-xs text-slate">{param.default}</code>
            </label>
          )}
        </div>
      </div>
    </div>
  );
}
