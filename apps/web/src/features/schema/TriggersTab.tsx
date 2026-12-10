import type { Dialect, TriggerDesign, TriggerInput, TriggerOpRequest } from "@dpilot/shared";
import { lazy, Suspense, useId, useState } from "react";
import { useTriggerOp } from "../../api/schema.ts";
import { buttonClass } from "../../ui/button.ts";
import { cellInputClass, inputClass } from "../../ui/form.tsx";
import { ErrorLine } from "../explorer/ServerOverview.tsx";
import { addButtonClass, selectClass } from "./editor-styles.ts";
import { useOpenInEditor } from "./open-in-editor.ts";
import { DropDialog } from "./PromptDialogs.tsx";
import { ReviewFlow } from "./ReviewFlow.tsx";
import {
  describeTrigger,
  inputOf,
  newTrigger,
  type TriggerEvent,
  type TriggerTiming,
  timingLabel,
  toggleEvent,
  triggerChanged,
  triggerRules,
  validateTrigger,
} from "./trigger-model.ts";
import type { TableDesigner } from "./use-table-designer.ts";

const TriggerBodyEditor = lazy(() => import("./TriggerBodyEditor.tsx"));

interface TriggersTabProps {
  designer: TableDesigner;
  target: string;
  db: string;
  dialect: Dialect;
  /** A read-only connection lists the triggers without any way to change them. */
  readOnly: boolean;
}

/** One trigger is being edited, created or dropped at a time; the table draft isn't involved. */
type Work =
  | { kind: "create" }
  | { kind: "edit"; trigger: TriggerDesign }
  | { kind: "drop"; trigger: TriggerDesign };

export function TriggersTab({ designer, target, db, dialect, readOnly }: TriggersTabProps) {
  const [work, setWork] = useState<Work | null>(null);
  const [review, setReview] = useState<TriggerOpRequest | null>(null);
  const [stale, setStale] = useState<string | null>(null);
  const ops = useTriggerOp(target, db);
  const openInEditor = useOpenInEditor(target, db);
  const { query } = designer;
  const design = query.data;

  if (design === undefined) {
    return query.isPending ? (
      <p className="text-slate">Loading triggers…</p>
    ) : (
      <ErrorLine error={query.error} onRetry={() => void query.refetch()} />
    );
  }

  const triggers = design.triggers;
  const ref = design.ref;
  const closeAll = () => {
    setReview(null);
    setWork(null);
  };
  const reload = () => {
    setStale(null);
    closeAll();
    void query.refetch();
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-rule pb-2">
        <h2 className="text-lg font-semibold">Triggers</h2>
        {!readOnly && (
          <button
            type="button"
            disabled={work !== null}
            onClick={() => setWork({ kind: "create" })}
            className={addButtonClass}
          >
            Add trigger
          </button>
        )}
      </div>
      {stale !== null && (
        <div
          role="alert"
          className="flex flex-wrap items-baseline justify-between gap-3 border-l-2 border-down bg-white/60 py-3 pr-4 pl-4"
        >
          <p>{stale}</p>
          <button type="button" onClick={reload} className={buttonClass.primary}>
            Reload
          </button>
        </div>
      )}
      {work?.kind === "create" && (
        <TriggerForm
          key="new"
          dialect={dialect}
          original={null}
          otherNames={triggers.map((item) => item.name)}
          onSubmit={(trigger) =>
            setReview({ ref, op: "create", trigger, originalName: null, version: null })
          }
          onCancel={() => setWork(null)}
        />
      )}
      {triggers.length === 0 && work?.kind !== "create" && (
        <p className="text-slate">
          No triggers. A trigger runs SQL automatically when rows are inserted, updated or deleted.
        </p>
      )}
      <ul className="flex flex-col gap-4">
        {triggers.map((trigger) =>
          work?.kind === "edit" && work.trigger.name === trigger.name ? (
            <li key={trigger.name}>
              <TriggerForm
                dialect={dialect}
                original={trigger}
                otherNames={triggers.filter((i) => i.name !== trigger.name).map((i) => i.name)}
                onSubmit={(input) =>
                  setReview({
                    ref,
                    op: "replace",
                    trigger: input,
                    originalName: trigger.name,
                    version: trigger.version,
                  })
                }
                onCancel={() => setWork(null)}
              />
            </li>
          ) : (
            <TriggerCard
              key={trigger.name}
              trigger={trigger}
              locked={readOnly || work !== null}
              onEdit={() => setWork({ kind: "edit", trigger })}
              onDrop={() => setWork({ kind: "drop", trigger })}
            />
          ),
        )}
      </ul>
      {work?.kind === "drop" && review === null && (
        <DropDialog
          title={`Drop trigger ${work.trigger.name}`}
          name={work.trigger.name}
          consequence={
            dialect === "postgres" && !work.trigger.managed
              ? "Dropping removes this trigger. Its function is kept. It can't be undone."
              : `Dropping removes this trigger${work.trigger.managed ? " and its function" : ""}. It can't be undone.`
          }
          onCancel={() => setWork(null)}
          onSubmit={() =>
            setReview({
              ref,
              op: "drop",
              trigger: inputOf(work.trigger),
              originalName: work.trigger.name,
              version: work.trigger.version,
            })
          }
        />
      )}
      {review !== null && (
        <ReviewFlow
          load={() => ops.preview.mutateAsync(review)}
          run={(confirmed) => ops.apply.mutateAsync({ ...review, confirmed })}
          applyLabel={review.op === "drop" ? "Drop trigger and apply" : undefined}
          onOpenInEditor={openInEditor}
          onStale={setStale}
          onDone={() => {
            closeAll();
            void query.refetch();
          }}
          onCancel={() => {
            setReview(null);
            if (work?.kind === "drop") setWork(null);
          }}
        />
      )}
    </div>
  );
}

interface TriggerCardProps {
  trigger: TriggerDesign;
  locked: boolean;
  onEdit: () => void;
  onDrop: () => void;
}

function TriggerCard({ trigger, locked, onEdit, onDrop }: TriggerCardProps) {
  return (
    <li className="flex flex-col gap-2 border border-l-2 border-rule border-l-transparent bg-white/40 p-4">
      <div className="flex flex-wrap items-center gap-3">
        <p className="font-mono font-semibold">{trigger.name}</p>
        <span className="rounded-sm border border-rule px-2 text-xs font-medium text-slate">
          {trigger.managed ? "Managed by Dpilot" : trigger.editable ? "Editable" : "Read-only"}
        </span>
        <div className="ml-auto flex gap-2">
          {trigger.editable && (
            <button
              type="button"
              disabled={locked}
              aria-label={`Edit trigger ${trigger.name}`}
              onClick={onEdit}
              className={addButtonClass}
            >
              Edit
            </button>
          )}
          <button
            type="button"
            disabled={locked}
            aria-label={`Drop trigger ${trigger.name}`}
            onClick={onDrop}
            className={`${addButtonClass} hover:border-down hover:text-down`}
          >
            Drop
          </button>
        </div>
      </div>
      <p className="text-sm">{describeTrigger(trigger)}</p>
      {trigger.when !== null && trigger.when.trim() !== "" && (
        <p className="font-mono text-sm">When {trigger.when}</p>
      )}
      {!trigger.editable && (
        <p className="text-sm text-slate">
          Can't be edited: {trigger.reason ?? "Dpilot didn't create this trigger."} It can still be
          dropped.
        </p>
      )}
      <details>
        <summary className="cursor-pointer text-sm font-medium text-slate">Body</summary>
        <pre className="mt-2 max-h-64 overflow-auto border border-rule bg-white p-3 font-mono text-sm">
          {trigger.body}
        </pre>
      </details>
    </li>
  );
}

interface TriggerFormProps {
  dialect: Dialect;
  original: TriggerDesign | null;
  otherNames: readonly string[];
  onSubmit: (trigger: TriggerInput) => void;
  onCancel: () => void;
}

const TIMINGS: readonly TriggerTiming[] = ["before", "after"];

function TriggerForm({ dialect, original, otherNames, onSubmit, onCancel }: TriggerFormProps) {
  const [trigger, setTrigger] = useState<TriggerInput>(
    original === null ? newTrigger(dialect) : inputOf(original),
  );
  const ids = { name: useId(), timing: useId(), level: useId(), when: useId() };
  const rules = triggerRules(dialect);
  const problems = validateTrigger(dialect, trigger, otherNames);
  const mustBeStatement = trigger.events.includes("truncate");
  const ready = problems.length === 0 && triggerChanged(original, trigger);

  return (
    <form
      aria-label={original === null ? "New trigger" : `Edit trigger ${original.name}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) onSubmit(trigger);
      }}
      className="flex flex-col gap-4 border border-l-2 border-rule border-l-flag bg-white/60 p-4"
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <label htmlFor={ids.name} className="text-sm font-semibold">
            Name
          </label>
          <input
            id={ids.name}
            value={trigger.name}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setTrigger({ ...trigger, name: event.target.value })}
            className={inputClass}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={ids.timing} className="text-sm font-semibold">
            Timing
          </label>
          <select
            id={ids.timing}
            value={trigger.timing}
            onChange={(event) =>
              setTrigger({ ...trigger, timing: event.target.value as TriggerTiming })
            }
            className={selectClass}
          >
            {TIMINGS.map((timing) => (
              <option key={timing} value={timing}>
                {timingLabel(timing)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <fieldset className="flex flex-wrap items-center gap-x-5 gap-y-2 border-0 p-0">
        <legend className="mb-1 text-sm font-semibold">
          {rules.multipleEvents ? "Events" : "Event"}
        </legend>
        {rules.events.map((event: TriggerEvent) => (
          <label key={event} className="flex items-center gap-2">
            <input
              type={rules.multipleEvents ? "checkbox" : "radio"}
              name="trigger-event"
              checked={trigger.events.includes(event)}
              onChange={() => setTrigger(toggleEvent(dialect, trigger, event))}
            />
            {event.toUpperCase()}
          </label>
        ))}
      </fieldset>
      {rules.levels.length > 1 ? (
        <div className="flex flex-col gap-1 sm:max-w-xs">
          <label htmlFor={ids.level} className="text-sm font-semibold">
            Runs
          </label>
          <select
            id={ids.level}
            value={trigger.level}
            onChange={(event) =>
              setTrigger({ ...trigger, level: event.target.value as TriggerInput["level"] })
            }
            className={selectClass}
          >
            <option value="row" disabled={mustBeStatement}>
              For each row
            </option>
            <option value="statement">For each statement</option>
          </select>
          {mustBeStatement && (
            <p className="text-sm text-slate">A TRUNCATE trigger runs once per statement.</p>
          )}
        </div>
      ) : (
        <p className="text-sm text-slate">MySQL triggers run for each row.</p>
      )}
      {rules.when && (
        <div className="flex flex-col gap-1">
          <label htmlFor={ids.when} className="text-sm font-semibold">
            When (optional)
          </label>
          <input
            id={ids.when}
            value={trigger.when ?? ""}
            placeholder="OLD.status IS DISTINCT FROM NEW.status"
            spellCheck={false}
            onChange={(event) =>
              setTrigger({
                ...trigger,
                when: event.target.value === "" ? null : event.target.value,
              })
            }
            className={cellInputClass}
          />
          {trigger.level === "statement" && trigger.when !== null && (
            <p className="text-sm text-slate">
              Statement-level triggers can't refer to OLD or NEW in a condition.
            </p>
          )}
        </div>
      )}
      <div className="flex flex-col gap-1">
        <p className="text-sm font-semibold">
          {dialect === "mysql" ? "Body (one statement, usually BEGIN … END)" : "Body (plpgsql)"}
        </p>
        <div className="h-56 min-h-32 resize-y overflow-hidden border border-rule">
          <Suspense fallback={<p className="p-3 text-slate">Loading editor…</p>}>
            <TriggerBodyEditor
              dialect={dialect}
              value={trigger.body}
              onChange={(body) => setTrigger((current) => ({ ...current, body }))}
            />
          </Suspense>
        </div>
      </div>
      {problems.length > 0 && (
        <ul className="flex flex-col gap-1 text-sm text-down">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}
      <div className="flex gap-3">
        <button type="submit" disabled={!ready} className={buttonClass.primary}>
          Preview
        </button>
        <button type="button" onClick={onCancel} className={buttonClass.secondary}>
          Cancel
        </button>
      </div>
    </form>
  );
}
