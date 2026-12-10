import { dialectOf, type TableDraft } from "@dpilot/shared";
import { useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { useApplyDesign, usePreviewDesign, useSchemaOptions } from "../../api/schema.ts";
import { buttonClass } from "../../ui/button.ts";
import { databaseHref, tableHref } from "../explorer/paths.ts";
import { ErrorLine, useTarget } from "../explorer/ServerOverview.tsx";
import { DraftEditor } from "./DraftEditor.tsx";
import { blankDraft, validateDraft } from "./draft-model.ts";
import { LeaveGuard } from "./LeaveGuard.tsx";
import { useOpenInEditor } from "./open-in-editor.ts";
import { ReviewFlow } from "./ReviewFlow.tsx";

interface CreateTableScreenProps {
  target: string;
  db: string;
  schema: string | null;
}

export function CreateTableScreen({ target, db, schema }: CreateTableScreenProps) {
  const state = useTarget(target);
  const options = useSchemaOptions(target, db);
  if (state.status !== "found" || state.summary === undefined) {
    return <p className="text-slate">Loading…</p>;
  }
  if (options.data === undefined) {
    return options.isPending ? (
      <p className="text-slate">Loading…</p>
    ) : (
      <ErrorLine error={options.error} onRetry={() => void options.refetch()} />
    );
  }
  return (
    <Designer
      target={target}
      db={db}
      schema={schema}
      dialect={dialectOf(state.summary.engine)}
      options={options.data}
    />
  );
}

function Designer(props: {
  target: string;
  db: string;
  schema: string | null;
  dialect: ReturnType<typeof dialectOf>;
  options: NonNullable<ReturnType<typeof useSchemaOptions>["data"]>;
}) {
  const { target, db, schema, dialect, options } = props;
  const initial = useMemo(() => blankDraft(dialect, schema), [dialect, schema]);
  const [draft, setDraft] = useState<TableDraft>(initial);
  const [reviewing, setReviewing] = useState(false);
  const [, navigate] = useLocation();
  const preview = usePreviewDesign(target, db);
  const apply = useApplyDesign(target, db);
  const openInEditor = useOpenInEditor(target, db);

  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  const problems = [
    ...(draft.ref.table.trim() === "" ? ["Give the table a name."] : []),
    ...validateDraft(draft, options.features),
  ];

  return (
    <div className="flex flex-col gap-6">
      <LeaveGuard when={dirty && !reviewing} />
      <header>
        <Link href={databaseHref(target, db)} className={buttonClass.quiet}>
          Back to {db}
        </Link>
        <h1 className="mt-3 text-2xl font-semibold tracking-tight">New table</h1>
        <p className="mt-1 text-slate">{schema === null ? db : `${db} · ${schema}`}</p>
      </header>
      <DraftEditor
        draft={draft}
        base={null}
        dialect={dialect}
        options={options}
        onEdit={(change) => setDraft(change)}
      />
      <div className="sticky bottom-0 z-10 border-t border-rule bg-chart/95 py-3 backdrop-blur">
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={problems.length > 0}
            onClick={() => setReviewing(true)}
            className={buttonClass.primary}
          >
            Preview
          </button>
          <Link href={databaseHref(target, db)} className={buttonClass.secondary}>
            Cancel
          </Link>
        </div>
        {problems.length > 0 && (
          <ul className="mt-2 flex flex-col gap-1 text-sm text-slate">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        )}
      </div>
      {reviewing && (
        <ReviewFlow
          load={() => preview.mutateAsync({ draft, version: null })}
          run={(confirmed) => apply.mutateAsync({ draft, version: null, confirmed })}
          applyLabel="Create table"
          onOpenInEditor={openInEditor}
          onCancel={() => setReviewing(false)}
          onDone={() =>
            navigate(tableHref(target, db, draft.ref.schema, draft.ref.table, "structure"))
          }
        />
      )}
    </div>
  );
}
