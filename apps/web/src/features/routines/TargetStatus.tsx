import { ErrorLine, type TargetState } from "../explorer/ServerOverview.tsx";

/** What to show instead of a screen's content while its server isn't found, as the overviews do. */
export function TargetStatus({ state }: { state: Exclude<TargetState, { status: "found" }> }) {
  switch (state.status) {
    case "loading":
      return <p className="text-slate">Loading…</p>;
    case "error":
      return <ErrorLine error={state.error} onRetry={state.retry} />;
    case "unavailable":
      return (
        <p role="alert" className="border-l-2 border-down pl-4">
          {state.message}
        </p>
      );
    case "missing":
      return (
        <p role="alert" className="border-l-2 border-down pl-4">
          Dpilot doesn't know this server. It may have been removed.
        </p>
      );
  }
}
