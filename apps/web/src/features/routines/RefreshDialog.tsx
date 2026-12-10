import type { ViewDetails } from "@dpilot/shared";
import { useState } from "react";
import { useViewRefresh } from "../../api/definitions.ts";
import { buttonClass } from "../../ui/button.ts";
import { Modal } from "../../ui/Modal.tsx";
import { Results } from "../sql/Results.tsx";
import { refreshStatement } from "./run-model.ts";
import { useScreenRun } from "./use-screen-run.ts";

/** The server caps a refresh's result at 1,000 rows; it returns none. */
const REFRESH_ROWS = 1000;
const NEVER_HIGHLIGHT = () => false;
const IGNORE_HIGHLIGHT = () => undefined;

interface RefreshDialogProps {
  target: string;
  db: string;
  details: ViewDetails;
  onClose: () => void;
}

/** Shows the REFRESH statement first, then runs it through the query runner so Esc cancels it. */
export function RefreshDialog({ target, db, details, onClose }: RefreshDialogProps) {
  const [concurrently, setConcurrently] = useState(details.canRefreshConcurrently);
  const refresh = useViewRefresh(target, db);
  const screen = useScreenRun(target, db, REFRESH_ROWS);
  // The details refetch after a refresh; CONCURRENTLY is sent only while they still allow it.
  const concurrent = concurrently && details.canRefreshConcurrently;
  const statement = refreshStatement(details.ref, concurrent);
  const started = screen.phase.phase !== "idle";

  function start() {
    screen.start(statement, (ids) =>
      refresh.mutateAsync({ ref: details.ref, concurrently: concurrent, ...ids }),
    );
  }

  return (
    <Modal title="Refresh materialized view" onClose={onClose} wide dismissible={!screen.busy}>
      {(close) => (
        <div className="mt-4 flex flex-col gap-4">
          <p>
            Refreshing runs the view's query again and replaces its stored rows. It can take a while
            on a big view.
          </p>
          {details.canRefreshConcurrently ? (
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={concurrently}
                disabled={screen.busy}
                onChange={(event) => setConcurrently(event.target.checked)}
              />
              Refresh concurrently, so reads of the view go on while it runs
            </label>
          ) : (
            <p className="text-sm text-slate">
              A concurrent refresh isn't offered: it needs a unique index on the view, and a view
              that is already populated.
            </p>
          )}
          <pre className="overflow-x-auto rounded-md border border-rule bg-white px-3 py-2 font-mono text-sm whitespace-pre-wrap break-all">
            {statement}
          </pre>
          {!concurrent && (
            <p role="status" className="border-l-2 border-flag pl-4">
              This refresh blocks reads of the view until it finishes.
            </p>
          )}
          {started && (
            <Results
              phase={screen.phase}
              dialect="postgres"
              shortcutHint=""
              highlightable={NEVER_HIGHLIGHT}
              onHighlight={IGNORE_HIGHLIGHT}
            />
          )}
          {screen.cancelFailed && (
            <p role="alert" className="border-l-2 border-down pl-4">
              Dpilot couldn't cancel this refresh. Try Cancel again.
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-3">
            {screen.busy ? (
              <button
                type="button"
                aria-keyshortcuts="Escape"
                onClick={() => void screen.cancel()}
                className={buttonClass.danger}
              >
                {screen.phase.phase === "running" && screen.phase.cancelling
                  ? "Cancelling…"
                  : "Cancel refresh"}
              </button>
            ) : (
              <>
                <button type="button" onClick={close} className={buttonClass.secondary}>
                  Close
                </button>
                <button type="button" onClick={start} className={buttonClass.primary}>
                  {started ? "Refresh again" : "Refresh"}
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </Modal>
  );
}
