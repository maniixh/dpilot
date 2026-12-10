import { useEffect, useRef, useState } from "react";
import { buttonClass } from "../../ui/button.ts";
import { Modal } from "../../ui/Modal.tsx";
import { isLeaving } from "./leave-guard.ts";

interface Pending {
  url: string;
  state: unknown;
  replace: boolean;
}

type HistoryWrite = (
  this: History,
  data: unknown,
  unused: string,
  url?: string | URL | null,
) => void;

const here = () => window.location.pathname + window.location.search;

let skipGuard = false;

/** Runs a navigation the guard must let through, e.g. after the table it guards is gone. */
export function leaveWithoutAsking(navigate: () => void): void {
  skipGuard = true;
  try {
    navigate();
  } finally {
    skipGuard = false;
  }
}

/**
 * While mounted, asks before the page is left: closing the tab, any in-app navigation (wouter
 * writes to `history`, so that is where it's caught) and the browser's back and forward buttons.
 */
export function LeaveGuard({ when }: { when: boolean }) {
  const [pending, setPending] = useState<Pending | null>(null);
  const release = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!when) return;
    const push = history.pushState;
    const replace = history.replaceState;
    let current = here();

    const intercept = (write: HistoryWrite, isReplace: boolean): HistoryWrite =>
      function (this: History, state, unused, url) {
        const to = url === undefined || url === null ? null : new URL(url, window.location.href);
        if (!skipGuard && to !== null && isLeaving(true, window.location.pathname, to.pathname)) {
          setPending({ url: to.pathname + to.search + to.hash, state, replace: isReplace });
          return;
        }
        write.call(this, state, unused, url);
        current = here();
      };

    // The URL has already changed by the time popstate fires, so put it back before wouter looks.
    const onPopState = (event: PopStateEvent) => {
      if (!isLeaving(true, current, window.location.pathname)) return;
      event.stopImmediatePropagation();
      const wanted = here();
      push.call(history, null, "", current);
      setPending({ url: wanted, state: null, replace: false });
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };

    history.pushState = intercept(push, false);
    history.replaceState = intercept(replace, true);
    window.addEventListener("popstate", onPopState, true);
    window.addEventListener("beforeunload", onBeforeUnload);
    release.current = () => {
      history.pushState = push;
      history.replaceState = replace;
    };
    return () => {
      release.current?.();
      release.current = null;
      window.removeEventListener("popstate", onPopState, true);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [when]);

  if (pending === null) return null;

  function leave(target: Pending) {
    release.current?.();
    setPending(null);
    (target.replace ? history.replaceState : history.pushState).call(
      history,
      target.state,
      "",
      target.url,
    );
  }

  return (
    <Modal title="Leave without saving?" onClose={() => setPending(null)}>
      {(close) => (
        <>
          <p className="mt-3">
            You have changes that haven't been applied. Leaving will lose them.
          </p>
          <div className="mt-6 flex justify-end gap-3">
            <button type="button" onClick={close} className={buttonClass.secondary}>
              Keep editing
            </button>
            <button type="button" onClick={() => leave(pending)} className={buttonClass.danger}>
              Discard and leave
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
