import type { DataErrorCode, SchemaErrorCode, TargetErrorCode } from "@dpilot/shared";
import { type Context, type Handler, Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { localRequestGuard } from "./auth/local-request.ts";
import { requireSession, sessionRoutes } from "./auth/session.ts";
import type { VersionSource } from "./catalog/versions.ts";
import {
  ConnectionError,
  type ConnectionErrorCode,
  type ConnectionService,
} from "./connections/types.ts";
import { DockerApiError } from "./docker/engine-api.ts";
import { type DockerClient, DockerTimeoutError, DockerUnavailableError } from "./docker/types.ts";
import { DataError, TargetError } from "./engines/types.ts";
import type { Explorer } from "./explorer/types.ts";
import { InstanceError, type InstanceService } from "./instances/service.ts";
import type { QueryService } from "./query/types.ts";
import { catalogRoutes } from "./routes/catalog.ts";
import { connectionRoutes } from "./routes/connections.ts";
import { dataRoutes } from "./routes/data.ts";
import { definitionRoutes } from "./routes/definitions.ts";
import { dockerRoutes } from "./routes/docker.ts";
import { explorerRoutes } from "./routes/explorer.ts";
import { healthRoutes } from "./routes/health.ts";
import { historyRoutes, savedQueryRoutes } from "./routes/history.ts";
import { instanceRoutes } from "./routes/instances.ts";
import { queryRoutes } from "./routes/query.ts";
import { schemaRoutes } from "./routes/schema.ts";
import type { DefinitionsService } from "./schema/definitions-service.ts";
import type { SchemaService } from "./schema/service.ts";
import { SchemaError } from "./schema/types.ts";
import {
  type HistoryStore,
  SavedQueryError,
  type SavedQueryErrorCode,
  type SavedQueryStore,
} from "./store/types.ts";

export interface AppDeps {
  token: string;
  version: string;
  startedAt: number;
  now: () => number;
  docker: DockerClient;
  instances: InstanceService;
  versions: VersionSource;
  connections: ConnectionService;
  explorer: Explorer;
  query: QueryService;
  schema: SchemaService;
  definitions: DefinitionsService;
  history: HistoryStore;
  savedQueries: SavedQueryStore;
  /** Serves the web UI; null in dev mode where Vite serves it. */
  staticFiles: Handler | null;
}

export function createApp(deps: AppDeps) {
  const api = new Hono()
    .route("/session", sessionRoutes(deps.token))
    .use(requireSession(deps.token))
    .route("/health", healthRoutes(deps))
    .route("/docker", dockerRoutes(deps.docker))
    .route("/catalog", catalogRoutes(deps.versions))
    .route("/instances", instanceRoutes(deps.instances))
    .route("/connections", connectionRoutes(deps.connections, deps.explorer))
    .get("/targets", async (c) => c.json(await deps.explorer.targets()))
    .route("/c", explorerRoutes(deps.explorer))
    .route("/c", dataRoutes(deps.explorer))
    .route("/c", schemaRoutes(deps.schema))
    .route("/c", definitionRoutes(deps.definitions))
    .route("/c", queryRoutes(deps.query))
    .route("/history", historyRoutes(deps.history))
    .route("/saved-queries", savedQueryRoutes(deps.savedQueries))
    .all("*", (c) => c.json({ error: "not_found" }, 404));

  const app = new Hono().use(localRequestGuard()).route("/api", api);

  if (deps.staticFiles) {
    app.get("*", deps.staticFiles);
  }

  app.onError(errorResponse);

  return app;
}

const CONNECTION_STATUS = {
  not_found: 404,
  label_taken: 409,
  password_required: 400,
  password_lost: 409,
  key_mismatch: 409,
} as const satisfies Record<ConnectionErrorCode, ContentfulStatusCode>;

const TARGET_STATUS = {
  target_not_found: 404,
  target_unavailable: 409,
  password_lost: 409,
  auth_failed: 502,
  unreachable: 502,
  tls_failed: 502,
  query_failed: 502,
  timeout: 504,
} as const satisfies Record<TargetErrorCode, ContentfulStatusCode>;

const SAVED_QUERY_STATUS = {
  not_found: 404,
  name_taken: 409,
} as const satisfies Record<SavedQueryErrorCode, ContentfulStatusCode>;

const DATA_STATUS = {
  invalid_request: 400,
  read_only: 403,
  not_editable: 409,
  row_not_found: 404,
  key_not_unique: 409,
  confirmation_required: 409,
  busy: 409,
  run_not_found: 404,
} as const satisfies Record<DataErrorCode, ContentfulStatusCode>;

const SCHEMA_STATUS = {
  invalid_request: 400,
  read_only: 403,
  not_found: 404,
  stale_design: 409,
  confirmation_required: 409,
  unsupported: 409,
  ddl_failed: 422,
} as const satisfies Record<SchemaErrorCode, ContentfulStatusCode>;

function schemaErrorBody(error: SchemaError) {
  if (error.failure !== null) return error.failure;
  const body = { error: error.code, message: error.message };
  if (error.statements !== null) return { ...body, statements: error.statements };
  if (error.reason !== null) return { ...body, reason: error.reason };
  return body;
}

/** Known failures carry a user-facing message; anything else stays a generic 500. */
function errorResponse(error: Error, c: Context) {
  if (error instanceof InstanceError) {
    return c.json(
      { error: error.code, message: error.message },
      error.code === "not_found" ? 404 : 409,
    );
  }
  if (error instanceof ConnectionError) {
    return c.json({ error: error.code, message: error.message }, CONNECTION_STATUS[error.code]);
  }
  if (error instanceof TargetError) {
    return c.json({ error: error.code, message: error.message }, TARGET_STATUS[error.code]);
  }
  if (error instanceof DataError) {
    const body = { error: error.code, message: error.message };
    return c.json(
      error.statements === null ? body : { ...body, statements: error.statements },
      DATA_STATUS[error.code],
    );
  }
  if (error instanceof SchemaError) {
    return c.json(schemaErrorBody(error), SCHEMA_STATUS[error.code]);
  }
  if (error instanceof SavedQueryError) {
    return c.json({ error: error.code, message: error.message }, SAVED_QUERY_STATUS[error.code]);
  }
  if (error instanceof DockerUnavailableError) {
    return c.json({ error: "docker_unavailable", message: error.message }, 503);
  }
  if (error instanceof DockerTimeoutError) {
    return c.json({ error: "docker_timeout", message: error.message }, 504);
  }
  if (error instanceof DockerApiError) {
    return c.json({ error: "docker_error", message: error.message }, 502);
  }
  console.error(error);
  return c.json({ error: "internal_error" }, 500);
}

export type AppType = ReturnType<typeof createApp>;
