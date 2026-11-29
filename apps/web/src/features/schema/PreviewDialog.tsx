import type { SchemaPreview } from "@dpilot/shared";
import { useEffect, useId, useRef } from "react";
import { buttonClass } from "../../ui/button.ts";
import { textRows } from "./present.ts";

interface PreviewDialogProps {
  preview: SchemaPreview;
  onApply: () => void;
  onOpenInEditor: (statements: readonly string[]) => void;
  onCancel: () => void;
  pending: boolean;
  /** Names what a destructive apply loses, e.g. "Drop 2 columns and apply". */
  applyLabel?: string;
  error?: string | null;
}

/** Modal listing the statements a change will run; destructive changes get a red Apply. */
export function PreviewDialog(props: PreviewDialogProps) {
  const { preview, pending, error = null } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const element = dialog.current;
    if (element !== null && !element.open) element.showModal();
  }, []);

  const label = props.applyLabel ?? (preview.destructive ? "Apply destructive changes" : "Apply");
  const script = preview.statements.map((statement) => `${statement};`).join("\n\n");

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onClose={props.onCancel}
      onCancel={(event) => {
        if (pending) event.preventDefault();
      }}
      className="m-auto w-[min(48rem,calc(100vw-2rem))] rounded-md bg-chart p-6 text-ink shadow-xl backdrop:bg-ink/40"
    >
      <h2 id={titleId} className="text-xl font-semibold">
        Review changes
      </h2>
      {preview.statements.length === 0 ? (
        <p className="mt-3 text-slate">There is nothing to change.</p>
      ) : (
        <textarea
          readOnly
          aria-label="Statements to run"
          value={script}
          rows={textRows(script, 20)}
          spellCheck={false}
          wrap="off"
          className="mt-3 w-full resize-y border border-rule bg-white p-4 font-mono text-sm"
        />
      )}
      {preview.destructiveReasons.length > 0 && (
        <ul className="mt-3 flex flex-col gap-1 border-l-2 border-down pl-4">
          {preview.destructiveReasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
      {preview.warnings.length > 0 && (
        <ul className="mt-3 flex flex-col gap-1 border-l-2 border-flag pl-4">
          {preview.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
      {error !== null && (
        <p role="alert" className="mt-4 text-down">
          {error}
        </p>
      )}
      <div className="mt-6 flex flex-wrap justify-end gap-3">
        <button
          type="button"
          disabled={pending}
          onClick={() => dialog.current?.close()}
          className={buttonClass.secondary}
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={preview.statements.length === 0}
          onClick={() => props.onOpenInEditor(preview.statements)}
          className={buttonClass.secondary}
        >
          Open in SQL editor
        </button>
        <button
          type="button"
          disabled={pending || preview.statements.length === 0}
          onClick={props.onApply}
          className={preview.destructive ? buttonClass.danger : buttonClass.primary}
        >
          {pending ? "Applying…" : label}
        </button>
      </div>
    </dialog>
  );
}
