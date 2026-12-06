import {
  type DefinitionKind,
  type DefinitionOpRequest,
  type Dialect,
  dialectOf,
  type EngineId,
} from "@dpilot/shared";
import { type ReactNode, useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { useIsReadOnlyTarget } from "../../api/connections.ts";
import {
  useDefinitionApply,
  useDefinitionPreview,
  useRoutine,
  useView,
} from "../../api/definitions.ts";
import { useServerInfo } from "../../api/explorer.ts";
import { buttonClass } from "../../ui/button.ts";
import { databaseHref, routineHref, viewHref } from "../explorer/paths.ts";
import { ErrorLine, useTarget } from "../explorer/ServerOverview.tsx";
import { LeaveGuard, leaveWithoutAsking } from "../schema/LeaveGuard.tsx";
import { useOpenInEditor } from "../schema/open-in-editor.ts";
import { ReviewFlow } from "../schema/ReviewFlow.tsx";
import { SqlEditor } from "../sql/SqlEditor.tsx";
import {
  DEFINITION_LABELS,
  type DefinitionObject,
  definitionRequest,
  type LoadedDefinition,
  loadDefinition,
  objectLabel,
} from "./definition-model.ts";
import { TargetStatus } from "./TargetStatus.tsx";
import { definitionTemplate, newDefinitionKinds, templateKinds } from "./templates.ts";

const NO_SCHEMA: Record<string, string[]> = {};
const never = () => false;
const nothing = () => {};

interface DefinitionEditorScreenProps {
  target: string;
  db: string;
  schema: string | null;
  kind: DefinitionKind;
  /** The object being edited; null for a new one. */
  edit: { name: string; args: string | null } | null;
}

/** "New function" or "Edit view": the full CREATE statement as text, previewed then applied. */
export function DefinitionEditorScreen(props: DefinitionEditorScreenProps) {
  const { target, db, schema, kind, edit } = props;
  const state = useTarget(target);
  const readOnly = useIsReadOnlyTarget(target);
  const label = DEFINITION_LABELS[kind];
  const where = schema === null ? db : `${db} · ${schema}`;
  const title =
    edit === null ? `New ${label}` : `Edit ${objectLabel({ target, db, schema, kind, ...edit })}`;
  const kindLabel = `${label.charAt(0).toUpperCase()}${label.slice(1)}`;
  // An object's name reads as code; "New function" doesn't.
  const font = edit === null ? "" : "font-mono";
  const subline = edit === null ? `In ${where}` : `${kindLabel} in ${where}`;

  let body: ReactNode;
  if (state.status !== "found") {
    body = <TargetStatus state={state} />;
  } else if (readOnly) {
    body = (
      <p role="alert" className="border-l-2 border-down pl-4">
        This connection is read-only, so views and routines can't be created, changed or dropped
        here.
      </p>
    );
  } else if (edit === null) {
    body = <NewDefinition {...props} engine={state.summary.engine} />;
  } else if (kind === "view" || kind === "materialized_view") {
    body = <EditView {...props} name={edit.name} engine={state.summary.engine} />;
  } else {
    body = <EditRoutine {...props} kind={kind} edit={edit} engine={state.summary.engine} />;
  }

  return (
    <div className="flex flex-col gap-5">
      <header>
        <Link href={databaseHref(target, db)} className={buttonClass.quiet}>
          Back to {db}
        </Link>
        <h1 className={`mt-3 text-2xl font-semibold tracking-tight break-all ${font}`}>{title}</h1>
        <p className="mt-1 text-slate">{subline}</p>
      </header>
      {body}
    </div>
  );
}

function Refusal({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="border-l-2 border-down pl-4">
      {children}
    </p>
  );
}

function NewDefinition(props: DefinitionEditorScreenProps & { engine: EngineId }) {
  const { target, db, schema, kind, engine } = props;
  const dialect = dialectOf(engine);
  const info = useServerInfo(target);
  const template = useMemo(
    () =>
      templateKinds(dialect).includes(kind)
        ? definitionTemplate(dialect, kind, db, schema)
        : null,
    [dialect, kind, db, schema],
  );
  if (template === null) return <Refusal>MySQL and MariaDB have no materialized views.</Refusal>;
  // PostgreSQL has procedures from 11, so a procedure waits for the server's version.
  if (kind === "procedure" && engine === "postgres") {
    if (info.data === undefined) {
      return info.isPending ? (
        <p className="text-slate">Loading…</p>
      ) : (
        <ErrorLine error={info.error} onRetry={() => void info.refetch()} />
      );
    }
    if (!newDefinitionKinds(engine, info.data.version).includes("procedure")) {
      return <Refusal>Procedures need PostgreSQL 11 or later. Create a function instead.</Refusal>;
    }
  }
  const label = DEFINITION_LABELS[kind];
  return (
    <DefinitionForm
      target={target}
      db={db}
      dialect={dialect}
      load={() => ({
        text: template,
        request: (text) => definitionRequest({ op: "create", kind, schema, text }),
      })}
      editing={null}
      applyLabel={`Create ${label}`}
      back={databaseHref(target, db)}
      after={databaseHref(target, db)}
    />
  );
}

/** Loaded state shared by the edit screens: the form remounts with the latest text on reload. */
function useReload(refetch: () => Promise<unknown>) {
  const [generation, setGeneration] = useState(0);
  return {
    generation,
    reload: () => {
      void refetch().then(() => setGeneration((value) => value + 1));
    },
  };
}

function EditView(props: DefinitionEditorScreenProps & { name: string; engine: EngineId }) {
  const { target, db, schema, name, engine } = props;
  const ref = useMemo(() => ({ schema, table: name }), [schema, name]);
  const query = useView(target, db, ref);
  const { generation, reload } = useReload(query.refetch);
  const details = query.data;
  if (details === undefined) {
    return query.isPending ? (
      <p className="text-slate">Loading…</p>
    ) : (
      <ErrorLine error={query.error} onRetry={() => void query.refetch()} />
    );
  }
  const object: DefinitionObject = {
    target,
    db,
    schema: details.ref.schema,
    kind: details.materialized ? "materialized_view" : "view",
    name: details.ref.table,
    args: null,
  };
  const { definition, version } = details;
  return (
    <DefinitionForm
      key={generation}
      target={target}
      db={db}
      dialect={dialectOf(engine)}
      load={() => loadDefinition(object, definition, version)}
      editing={object}
      back={viewHref(target, db, schema, name)}
      after={viewHref(target, db, schema, name, "definition")}
      onReload={reload}
    />
  );
}

function EditRoutine(
  props: DefinitionEditorScreenProps & {
    kind: "procedure" | "function";
    edit: { name: string; args: string | null };
    engine: EngineId;
  },
) {
  const { target, db, schema, kind, edit, engine } = props;
  const dialect = dialectOf(engine);
  const ref = useMemo(
    () => ({ schema, kind, name: edit.name, args: edit.args }),
    [schema, kind, edit.name, edit.args],
  );
  const query = useRoutine(target, db, ref);
  const { generation, reload } = useReload(query.refetch);
  const details = query.data;
  if (details === undefined) {
    return query.isPending ? (
      <p className="text-slate">Loading…</p>
    ) : (
      <ErrorLine error={query.error} onRetry={() => void query.refetch()} />
    );
  }
  if (details.managedTrigger) {
    return (
      <Refusal>
        Dpilot manages this function for a trigger. Change it from the table's Triggers tab.
      </Refusal>
    );
  }
  if (details.definition === null) {
    return (
      <Refusal>
        {details.definitionNote ??
          "The server didn't return this routine's definition, so it can't be edited here."}
      </Refusal>
    );
  }
  const object: DefinitionObject = { target, db, ...details.ref };
  const { definition, version } = details;
  const label = DEFINITION_LABELS[kind];
  const screen = (tab?: "definition") => routineHref(target, db, schema, details.ref, tab);
  return (
    <DefinitionForm
      key={generation}
      target={target}
      db={db}
      dialect={dialect}
      load={() => loadDefinition(object, definition, version)}
      editing={object}
      back={screen()}
      after={screen("definition")}
      onReload={reload}
      // MySQL replaces a routine with DROP, then CREATE; a failed CREATE leaves it dropped.
      {...(dialect === "mysql" ? { failureNote: droppedNote(label) } : {})}
    />
  );
}

const droppedNote = (label: string) =>
  `The ${label} was dropped and wasn't created again. Fix the statement in the SQL editor, ` +
  `or copy your text and create the ${label} as new.`;

const HINTS: Record<Dialect, string> = {
  mysql: "Write one CREATE statement. It is sent as a whole, so no DELIMITER is needed.",
  postgres:
    "Write one CREATE statement, with the name qualified by its schema. Name the parameters " +
    "rather than using $1.",
};

const replaceHint = (label: string) =>
  `This replaces the ${label}. To rename it or change its arguments, create it as new, then ` +
  "drop the old one.";

interface DefinitionFormProps {
  target: string;
  db: string;
  dialect: Dialect;
  /**
   * Called once, when the form mounts: the text to open with and the request builder for it. For
   * an edit it holds the version loaded with that text, so a refetch in the background can't pair
   * a newer version with older text. Reload remounts the form to take the latest.
   */
  load: () => Pick<LoadedDefinition, "text" | "request">;
  /** The object being replaced, or null for a create. */
  editing: DefinitionObject | null;
  applyLabel?: string;
  /** Where Discard goes. */
  back: string;
  /** Where to go once the change is applied. */
  after: string;
  /** Edits only: reloads the object after it changed under the editor. */
  onReload?: () => void;
  failureNote?: string;
}

function DefinitionForm(props: DefinitionFormProps) {
  const { target, db, dialect, editing } = props;
  const [loaded] = useState(props.load);
  const base = loaded.text;
  const [text, setText] = useState(base);
  const [review, setReview] = useState<DefinitionOpRequest | null>(null);
  const [stale, setStale] = useState<string | null>(null);
  const [, navigate] = useLocation();
  const preview = useDefinitionPreview(target, db);
  const apply = useDefinitionApply(target, db);
  const openInEditor = useOpenInEditor(target, db);
  const dirty = text !== base;
  const empty = text.trim() === "";
  const leave = (to: string) => leaveWithoutAsking(() => navigate(to));
  const label = editing === null ? null : DEFINITION_LABELS[editing.kind];

  return (
    <div className="flex flex-col gap-4">
      <LeaveGuard when={dirty && review === null} />
      {stale !== null && (
        <div
          role="alert"
          className="flex flex-wrap items-baseline justify-between gap-3 border-l-2 border-down bg-white/60 py-3 pr-4 pl-4"
        >
          <p>{stale} Reloading replaces your text with the current definition.</p>
          {props.onReload !== undefined && (
            <button type="button" onClick={props.onReload} className={buttonClass.primary}>
              Reload
            </button>
          )}
        </div>
      )}
      <p className="text-sm text-slate">
        {label === null ? HINTS[dialect] : `${HINTS[dialect]} ${replaceHint(label)}`}
      </p>
      <div className="h-[60vh] min-h-64 overflow-hidden border border-rule">
        <SqlEditor
          value={text}
          dialect={dialect}
          schema={NO_SCHEMA}
          errorRange={null}
          onChange={setText}
          onRunSelection={nothing}
          onRunAll={nothing}
          onCancel={never}
          label="Definition"
        />
      </div>
      <div className="sticky bottom-0 z-10 border-t border-rule bg-chart/95 py-3 backdrop-blur">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={empty || stale !== null}
            onClick={() => setReview(loaded.request(text))}
            className={buttonClass.primary}
          >
            Preview
          </button>
          <button type="button" onClick={() => leave(props.back)} className={buttonClass.secondary}>
            Discard
          </button>
          {dirty && <span className="text-sm text-slate">Not applied yet.</span>}
        </div>
        {empty && <p className="mt-2 text-sm text-slate">Write the definition first.</p>}
      </div>
      {review !== null && (
        <ReviewFlow
          load={() => preview.mutateAsync(review)}
          run={(confirmed) => apply.mutateAsync({ ...review, confirmed })}
          {...(props.applyLabel === undefined ? {} : { applyLabel: props.applyLabel })}
          {...(props.failureNote === undefined ? {} : { failureNote: props.failureNote })}
          onOpenInEditor={openInEditor}
          onStale={setStale}
          onCancel={() => setReview(null)}
          onDone={() => leave(props.after)}
        />
      )}
    </div>
  );
}
