import type { DdlFailure } from "@dpilot/shared";
import { useState } from "react";
import { buttonClass } from "../../ui/button.ts";
import { Modal } from "../../ui/Modal.tsx";
import type { OpenInEditor } from "./open-in-editor.ts";

function StatementList({ label, statements }: { label: string; statements: readonly string[] }) {
  if (statements.length === 0) return null;
  return (
    <section className="mt-4">
      <h3 className="text-sm font-semibold text-slate">{label}</h3>
      <ul className="mt-1 flex flex-col gap-1">
        {statements.map((statement) => (
          <li key={statement} className="font-mono text-sm break-all">
            {statement}
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Shown when a statement failed partway: which one, what the engine said, and what ran or
 * didn't. The failed and unrun statements can be taken to the SQL editor.
 */
export function FailureDialog(props: {
  failure: DdlFailure;
  onOpenInEditor: OpenInEditor;
  onClose: () => void;
  /** What the applied statements left behind; the default speaks of a table draft. */
  appliedNote?: string;
}) {
  const { failure } = props;
  const [error, setError] = useState<string | null>(null);
  const rest = [failure.statement, ...failure.notRun];

  return (
    <Modal title="The change didn't go through" onClose={props.onClose} wide>
      {(close) => (
        <>
          <p role="alert" className="mt-3 border-l-2 border-down pl-4">
            {failure.message}
          </p>
          <section className="mt-4">
            <h3 className="text-sm font-semibold text-slate">Failed statement</h3>
            <pre className="mt-1 overflow-x-auto border border-rule bg-white p-3 font-mono text-sm">
              {failure.statement}
            </pre>
          </section>
          <StatementList label="Already applied" statements={failure.applied} />
          <StatementList label="Not run" statements={failure.notRun} />
          {failure.applied.length > 0 && (
            <p className="mt-4 text-slate">
              {props.appliedNote ??
                "The applied statements stay in effect. Your draft hasn't changed; reload the table to see its current structure."}
            </p>
          )}
          {error !== null && (
            <p role="alert" className="mt-4 text-down">
              {error}
            </p>
          )}
          <div className="mt-6 flex flex-wrap justify-end gap-3">
            <button type="button" onClick={close} className={buttonClass.secondary}>
              Close
            </button>
            <button
              type="button"
              onClick={() => setError(props.onOpenInEditor(rest))}
              className={buttonClass.primary}
            >
              Open in SQL editor
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
