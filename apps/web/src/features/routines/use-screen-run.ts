import type { QueryRun } from "@dpilot/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../../api/client.ts";
import { queryRequests } from "../../api/query.ts";
import {
  beginRun,
  failRun,
  isBusy,
  markCancelling,
  type RunPhase,
  settleRun,
} from "../sql/editor-model.ts";

const IDLE: RunPhase = { phase: "idle" };

export interface RunIds {
  runId: string;
  tab: string;
}

/**
 * One query-runner session per open screen, as the SQL editor has one per tab: runs share it,
 * Esc or Cancel stops the current one, and leaving the screen closes it.
 */
export function useScreenRun(target: string, db: string, maxRows: number) {
  const [tab] = useState(() => crypto.randomUUID());
  const [phase, setPhase] = useState<RunPhase>(IDLE);
  const [cancelFailed, setCancelFailed] = useState(false);
  const running = useRef<string | null>(null);
  const busy = isBusy(phase);

  function start(sql: string, execute: (ids: RunIds) => Promise<QueryRun>): void {
    if (running.current !== null) return;
    const runId = crypto.randomUUID();
    running.current = runId;
    setCancelFailed(false);
    const request = { runId, tab, sql, database: db, maxRows, confirmed: true };
    setPhase((current) => beginRun(current, request, { sql, offset: 0 }));
    execute({ runId, tab })
      .then(
        (run) => setPhase((current) => settleRun(current, { kind: "run", run })),
        (error: unknown) =>
          setPhase((current) =>
            failRun(current, error instanceof Error ? error : new Error(String(error))),
          ),
      )
      .finally(() => {
        running.current = null;
      });
  }

  const cancel = useCallback(async (): Promise<void> => {
    const runId = running.current;
    if (runId === null) return;
    setPhase(markCancelling);
    try {
      await queryRequests.cancel(target, runId);
    } catch (error) {
      // 404 means the run finished before the cancel arrived, which is what was wanted.
      if (error instanceof ApiError && error.code === "run_not_found") return;
      setCancelFailed(true);
    }
  }, [target]);

  useEffect(() => {
    if (!busy) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      void cancel();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [busy, cancel]);

  useEffect(
    () => () => {
      // The server also closes idle sessions, so a failed cleanup needs no answer here.
      const runId = running.current;
      const stop = runId === null ? Promise.resolve() : queryRequests.cancel(target, runId);
      void stop
        .catch(() => undefined)
        .then(() => queryRequests.closeTab(target, tab))
        .catch(() => undefined);
    },
    [target, tab],
  );

  return { tab, phase, busy, cancelFailed, start, cancel };
}
