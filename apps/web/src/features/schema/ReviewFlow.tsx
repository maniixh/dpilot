import type { DdlFailure, SchemaPreview } from "@dpilot/shared";
import { useEffect, useRef, useState } from "react";
import { buttonClass } from "../../ui/button.ts";
import { Modal } from "../../ui/Modal.tsx";
import { FailureDialog } from "./FailureDialog.tsx";
import { describeSchemaError, type SchemaFailure } from "./failure.ts";
import type { OpenInEditor } from "./open-in-editor.ts";
import { PreviewDialog } from "./PreviewDialog.tsx";

interface ReviewFlowProps {
  load: () => Promise<SchemaPreview>;
  /** Runs the change; `confirmed` is true once the user pressed a destructive Apply. */
  run: (confirmed: boolean) => Promise<unknown>;
  onOpenInEditor: OpenInEditor;
  onDone: () => void;
  onCancel: () => void;
  /** The table changed under the draft; the caller shows its Reload banner. */
  onStale?: (text: string) => void;
  applyLabel?: string;
  /** Passed to the failure dialog: what a partly applied change left behind. */
  failureNote?: string;
}

const failureText = (failure: SchemaFailure): string =>
  failure.kind === "ddl_failed" ? failure.failure.message : failure.text;

type Phase =
  | { kind: "loading" }
  | { kind: "ready"; preview: SchemaPreview; applying: boolean; error: string | null }
  | { kind: "failed"; failure: DdlFailure }
  | { kind: "error"; text: string };

/** Preview, then apply: loads the statements, shows them, runs them, and explains a failure. */
export function ReviewFlow(props: ReviewFlowProps) {
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const callbacks = useRef(props);
  callbacks.current = props;

  useEffect(() => {
    let current = true;
    callbacks.current
      .load()
      .then((preview) => {
        if (current) setPhase({ kind: "ready", preview, applying: false, error: null });
      })
      .catch((error: unknown) => {
        if (!current) return;
        const failure = describeSchemaError(error);
        if (failure.kind === "stale") {
          callbacks.current.onStale?.(failure.text);
          callbacks.current.onCancel();
        } else {
          setPhase({ kind: "error", text: failureText(failure) });
        }
      });
    return () => {
      current = false;
    };
  }, []);

  async function apply(preview: SchemaPreview) {
    setPhase({ kind: "ready", preview, applying: true, error: null });
    try {
      await props.run(preview.destructive);
      props.onDone();
    } catch (error: unknown) {
      const failure = describeSchemaError(error);
      if (failure.kind === "stale") {
        props.onStale?.(failure.text);
        props.onCancel();
      } else if (failure.kind === "ddl_failed") {
        setPhase({ kind: "failed", failure: failure.failure });
      } else {
        setPhase({ kind: "ready", preview, applying: false, error: failureText(failure) });
      }
    }
  }

  switch (phase.kind) {
    case "loading":
      return (
        <Modal title="Preparing the preview" onClose={props.onCancel}>
          {(close) => (
            <>
              <p role="status" className="mt-3 text-slate">
                Working out the statements…
              </p>
              <div className="mt-6 flex justify-end">
                <button type="button" onClick={close} className={buttonClass.secondary}>
                  Cancel
                </button>
              </div>
            </>
          )}
        </Modal>
      );
    case "error":
      return (
        <Modal title="Can't preview this change" onClose={props.onCancel}>
          {(close) => (
            <>
              <p role="alert" className="mt-3 border-l-2 border-down pl-4">
                {phase.text}
              </p>
              <div className="mt-6 flex justify-end">
                <button type="button" onClick={close} className={buttonClass.secondary}>
                  Close
                </button>
              </div>
            </>
          )}
        </Modal>
      );
    case "failed":
      return (
        <FailureDialog
          failure={phase.failure}
          onOpenInEditor={props.onOpenInEditor}
          onClose={props.onCancel}
          {...(props.failureNote === undefined ? {} : { appliedNote: props.failureNote })}
        />
      );
    case "ready":
      return (
        <ReadyDialog
          phase={phase}
          applyLabel={props.applyLabel}
          onApply={() => void apply(phase.preview)}
          onOpenInEditor={props.onOpenInEditor}
          onCancel={props.onCancel}
        />
      );
  }
}

function ReadyDialog(props: {
  phase: Extract<Phase, { kind: "ready" }>;
  applyLabel: string | undefined;
  onApply: () => void;
  onOpenInEditor: OpenInEditor;
  onCancel: () => void;
}) {
  const [openError, setOpenError] = useState<string | null>(null);
  const { preview, applying, error } = props.phase;
  return (
    <PreviewDialog
      preview={preview}
      pending={applying}
      error={error ?? openError}
      {...(props.applyLabel === undefined ? {} : { applyLabel: props.applyLabel })}
      onApply={props.onApply}
      onOpenInEditor={(statements) => setOpenError(props.onOpenInEditor(statements))}
      onCancel={props.onCancel}
    />
  );
}
