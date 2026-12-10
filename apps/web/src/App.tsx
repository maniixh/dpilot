import { lazy, type ReactNode, Suspense, useEffect, useState } from "react";
import { Link, Route, Switch, useLocation, useSearch } from "wouter";
import { ApiError } from "./api/client.ts";
import { useDockerStatus, useHealth } from "./api/status.ts";
import {
  EditConnectionScreen,
  NewConnectionScreen,
} from "./features/connections/ConnectionScreens.tsx";
import { TableScreen } from "./features/data/TableScreen.tsx";
import { DatabaseOverview } from "./features/explorer/DatabaseOverview.tsx";
import { parseExplorerPath } from "./features/explorer/paths.ts";
import { ServerOverview } from "./features/explorer/ServerOverview.tsx";
import { Sidebar } from "./features/explorer/Sidebar.tsx";
import { HomeScreen } from "./features/instances/HomeScreen.tsx";
import { InstanceScreen } from "./features/instances/InstanceScreen.tsx";
import { NewInstanceScreen } from "./features/instances/NewInstanceScreen.tsx";
import { SchemaPrint } from "./features/print/SchemaPrint.tsx";
import { RoutineScreen } from "./features/routines/RoutineScreen.tsx";
import { ViewScreen } from "./features/routines/ViewScreen.tsx";
import { CreateTableScreen } from "./features/schema/CreateTableScreen.tsx";
import { StatusScreen } from "./features/status/StatusScreen.tsx";
import { shellView } from "./features/status/shell.ts";
import { type SessionState, useSession } from "./session/use-session.ts";
import { useMediaQuery } from "./ui/use-media-query.ts";

// Both hold CodeMirror, which stays out of the main chunk.
const DefinitionEditorScreen = lazy(() =>
  import("./features/routines/DefinitionEditor.tsx").then((module) => ({
    default: module.DefinitionEditorScreen,
  })),
);
// React Flow and ELK are loaded only on the diagram route.
const ErdScreen = lazy(() =>
  import("./features/erd/ErdScreen.tsx").then((module) => ({ default: module.ErdScreen })),
);
const EditorScreen = lazy(() =>
  import("./features/sql/EditorScreen.tsx").then((module) => ({ default: module.EditorScreen })),
);

export function App() {
  const session = useSession();
  const ready = session === "ready";
  const health = useHealth(ready);
  const docker = useDockerStatus(ready);

  const unauthorized = [health.error, docker.error].some(
    (error) => error instanceof ApiError && error.status === 401,
  );
  const failed = !unauthorized && (health.isError || docker.isError);
  const dockerRunning = docker.data?.state === "running";
  const [seenRunning, setSeenRunning] = useState(false);
  useEffect(() => {
    if (dockerRunning) setSeenRunning(true);
  }, [dockerRunning]);
  const view = shellView(docker.data, seenRunning);
  const appView = ready && !unauthorized && !failed && view !== "status";
  // Subscribe to navigation, but parse the raw pathname so encoded names stay intact.
  useLocation();
  const route = parseExplorerPath(window.location.pathname);
  const fullWidth =
    appView &&
    (route?.kind === "table" ||
      route?.kind === "view" ||
      route?.kind === "routine" ||
      route?.kind === "definition-new" ||
      route?.kind === "definition-edit" ||
      route?.kind === "editor" ||
      route?.kind === "erd" ||
      route?.kind === "new-table");
  const width = fullWidth ? "max-w-none" : appView ? "max-w-7xl" : "max-w-5xl";

  return (
    <div className={`mx-auto flex min-h-dvh flex-col px-6 py-8 sm:px-10 ${width}`}>
      <header data-print-hide className="mb-16 flex items-center gap-3">
        <Link href="/" className="flex items-center gap-3">
          <span aria-hidden className="size-4 rotate-45 bg-flag" />
          <span className="text-xl font-semibold tracking-tight">dpilot</span>
        </Link>
      </header>

      <main className="flex-1">
        {session !== "ready" ? (
          <SessionMessage state={session} />
        ) : unauthorized ? (
          <SessionMessage state="invalid-link" />
        ) : failed ? (
          <ServerDown />
        ) : view !== "status" ? (
          <AppLayout>
            {view === "app-docker-lost" && (
              <p role="alert" className="mb-10 border-l-2 border-down pl-4">
                Dpilot lost contact with Docker. Your database servers may have stopped. Dpilot
                checks again every 10 seconds.
              </p>
            )}
            <Switch>
              <Route path="/">
                <HomeScreen health={health.data} docker={docker.data} />
              </Route>
              <Route path="/new">
                <NewInstanceScreen />
              </Route>
              <Route path="/instances/:name">
                {(params) => <InstanceScreen key={params.name} name={params.name} />}
              </Route>
              <Route path="/connections/new">
                <NewConnectionScreen />
              </Route>
              <Route path="/connections/:id/edit">
                {(params) => <EditConnectionScreen key={params.id} id={params.id} />}
              </Route>
              <Route path="/c/*">
                <ExplorerScreen />
              </Route>
              <Route>
                <NotFound />
              </Route>
            </Switch>
          </AppLayout>
        ) : (
          <StatusScreen
            health={health.data}
            docker={docker.data}
            checking={docker.isFetching}
            onCheckAgain={() => docker.refetch()}
          />
        )}
      </main>
    </div>
  );
}

function ExplorerScreen() {
  // Subscribe to navigation, but parse the raw pathname: wouter's location is already decoded.
  // The search carries a routine's `?args=`, which tells PostgreSQL overloads apart.
  useLocation();
  useSearch();
  const path = parseExplorerPath(window.location.pathname + window.location.search);
  if (path === null) return <NotFound />;
  switch (path.kind) {
    case "target":
      return <ServerOverview key={path.target} target={path.target} />;
    case "database":
      return (
        <DatabaseOverview key={`${path.target}/${path.db}`} target={path.target} db={path.db} />
      );
    case "table":
      return (
        <TableScreen
          key={JSON.stringify([path.target, path.db, path.schema, path.table])}
          target={path.target}
          db={path.db}
          schema={path.schema}
          table={path.table}
        />
      );
    case "view":
      return (
        <ViewScreen
          key={JSON.stringify([path.target, path.db, path.schema, path.name])}
          target={path.target}
          db={path.db}
          schema={path.schema}
          name={path.name}
        />
      );
    case "routine":
      return (
        <RoutineScreen
          key={JSON.stringify([path.target, path.db, path.ref])}
          target={path.target}
          db={path.db}
          routine={path.ref}
        />
      );
    case "definition-new":
    case "definition-edit": {
      const edit = path.kind === "definition-edit" ? { name: path.name, args: path.args } : null;
      return (
        <Suspense fallback={<p className="text-slate">Loading…</p>}>
          <DefinitionEditorScreen
            key={JSON.stringify([path.target, path.db, path.schema, path.definitionKind, edit])}
            target={path.target}
            db={path.db}
            schema={path.schema}
            kind={path.definitionKind}
            edit={edit}
          />
        </Suspense>
      );
    }
    case "new-table":
      return (
        <CreateTableScreen
          key={JSON.stringify([path.target, path.db, path.schema])}
          target={path.target}
          db={path.db}
          schema={path.schema}
        />
      );
    case "erd":
      return (
        <Suspense fallback={<p className="text-slate">Loading…</p>}>
          <ErdScreen
            key={JSON.stringify([path.target, path.db, path.schema])}
            target={path.target}
            db={path.db}
            schema={path.schema}
          />
        </Suspense>
      );
    case "print":
      return (
        <SchemaPrint
          key={JSON.stringify([path.target, path.db, path.schema])}
          target={path.target}
          db={path.db}
          schema={path.schema}
        />
      );
    case "editor":
      return (
        <Suspense fallback={<p className="text-slate">Loading…</p>}>
          <EditorScreen key={`${path.target}/${path.db}`} target={path.target} db={path.db} />
        </Suspense>
      );
  }
}

function NotFound() {
  return (
    <Message title="There's nothing at this address.">
      <Link href="/" className="underline underline-offset-4">
        Go to your servers
      </Link>
    </Message>
  );
}

/**
 * The sidebar sits beside the content on wide screens and in a disclosure on narrow ones.
 * Chrome marked `data-print-hide` is left off paper by the schema print's stylesheet.
 */
function AppLayout({ children }: { children: ReactNode }) {
  const wide = useMediaQuery("(min-width: 768px)");
  if (!wide) {
    return (
      <div className="flex flex-col gap-10">
        <details data-print-hide className="border-y border-rule py-3">
          <summary className="cursor-pointer font-medium">Browse</summary>
          <div className="pt-4">
            <Sidebar />
          </div>
        </details>
        <div className="min-w-0">{children}</div>
      </div>
    );
  }
  return (
    <div className="flex items-start gap-10">
      <aside
        data-print-hide
        className="sticky top-8 max-h-[calc(100dvh-4rem)] w-72 shrink-0 overflow-y-auto pr-2"
      >
        <Sidebar />
      </aside>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

function SessionMessage({ state }: { state: Exclude<SessionState, "ready"> }) {
  if (state === "connecting") return <Message title="Connecting to Dpilot…" />;
  if (state === "failed") return <ServerDown />;
  return (
    <Message title="This link is no longer valid.">
      Open the link printed in the terminal where you ran dpilot. Each run creates a new one.
    </Message>
  );
}

function ServerDown() {
  return (
    <Message title="Dpilot's server isn't responding.">
      Check the terminal where you ran dpilot. If it stopped, start it again.
    </Message>
  );
}

function Message({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <section aria-live="polite" className="max-w-prose">
      <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
      {children && <p className="mt-4 text-lg text-slate">{children}</p>}
    </section>
  );
}
