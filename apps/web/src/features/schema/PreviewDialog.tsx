import type { SchemaPreview } from "@dpilot/shared";
import { buttonClass } from "../../ui/button.ts";
import { Modal } from "../../ui/Modal.tsx";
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
  const label = props.applyLabel ?? (preview.destructive ? "Apply destructive changes" : "Apply");
  const script = preview.statements.map((statement) => `${statement};`).join("\n\n");

  return (
    <Modal title="Review changes" onClose={props.onCancel} dismissible={!pending} wide>
      {(close) => (
        <>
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
              onClick={close}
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
              {pending ? "Applyingâ€¦" : label}
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
