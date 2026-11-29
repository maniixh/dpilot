import type { SchemaFeatures } from "@dpilot/shared";
import { useState } from "react";
import { useApplyDesign, usePreviewDesign } from "../../api/schema.ts";
import { buttonClass } from "../../ui/button.ts";
import { dropSummary, validateDraft } from "./draft-model.ts";
import { LeaveGuard } from "./LeaveGuard.tsx";
import { useOpenInEditor } from "./open-in-editor.ts";
import { ReviewFlow } from "./ReviewFlow.tsx";
import type { TableDesigner } from "./use-table-designer.ts";

interface DraftBarProps {
  designer: TableDesigner;
  target: string;
  db: string;
  features: SchemaFeatures | null;
}

/** The unsaved-changes bar for a table's draft, and the preview/apply flow it starts. */
export function DraftBar({ designer, target, db, features }: DraftBarProps) {
  const [reviewing, setReviewing] = useState(false);
  const preview = usePreviewDesign(target, db);
  const apply = useApplyDesign(target, db);
  const openInEditor = useOpenInEditor(target, db);
  const { base, draft, changes } = designer;

  const problems = draft === null || features === null ? [] : validateDraft(draft, features);
  const stale = designer.stale && !reviewing;

  return (
    <>
      <LeaveGuard when={changes > 0} />
      {stale && (
        <div
          role="alert"
          className="mb-4 flex flex-wrap items-baseline justify-between gap-3 border-l-2 border-down bg-white/60 py-3 pr-4 pl-4"
        >
          <p>
            This table changed after you started editing, so your changes can't be applied to it.
          </p>
          <button type="button" onClick={designer.discard} className={buttonClass.primary}>
            Reload
          </button>
        </div>
      )}
      {changes > 0 && base !== null && draft !== null && (
        <div className="sticky top-0 z-10 mb-6 border-b border-rule bg-chart/95 py-3 backdrop-blur">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <p aria-live="polite" className="font-semibold">
              {changes} {changes === 1 ? "change" : "changes"}
            </p>
            <button
              type="button"
              disabled={problems.length > 0 || designer.stale}
              onClick={() => setReviewing(true)}
              className={buttonClass.primary}
            >
              Preview
            </button>
            <button type="button" onClick={designer.discard} className={buttonClass.secondary}>
              Discard
            </button>
          </div>
          {problems.length > 0 && (
            <ul className="mt-2 flex flex-col gap-1 text-sm text-down">
              {problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {reviewing && base !== null && draft !== null && (
        <ReviewFlow
          load={() => preview.mutateAsync({ draft, version: base.version })}
          run={(confirmed) => apply.mutateAsync({ draft, version: base.version, confirmed })}
          applyLabel={applyLabelOf(dropSummary(base, draft))}
          onOpenInEditor={openInEditor}
          onStale={designer.markStale}
          onDone={() => {
            setReviewing(false);
            designer.applied();
          }}
          onCancel={() => setReviewing(false)}
        />
      )}
    </>
  );
}

export function applyLabelOf(drops: readonly string[]): string | undefined {
  return drops.length === 0 ? undefined : `Drop ${drops.join(", ")} and apply`;
}
