import type {
  DefinitionOpRequest,
  RoutineRef,
  RoutineRunRequest,
  RoutineStatementRequest,
  TableRef,
  ViewRefreshRequest,
} from "@dpilot/shared";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "./client.ts";
import { dataKeys } from "./data.ts";
import { retryUnlessClientError } from "./explorer.ts";
import { refreshDatabase } from "./schema.ts";

/** Hono's client inserts path params verbatim, so names are encoded here. */
const segment = encodeURIComponent;

const dbParam = (target: string, db: string) => ({
  param: { target: segment(target), db: segment(db) },
});

const viewQuery = (ref: TableRef): { name: string; schema?: string } =>
  ref.schema === null ? { name: ref.table } : { schema: ref.schema, name: ref.table };

/** Absent `args` means "the only one"; `""` is PostgreSQL's identity list for no arguments. */
function routineQuery(ref: RoutineRef) {
  return {
    kind: ref.kind,
    name: ref.name,
    ...(ref.schema === null ? {} : { schema: ref.schema }),
    ...(ref.args === null ? {} : { args: ref.args }),
  };
}

export const definitionRequests = {
  view: (target: string, db: string, ref: TableRef) =>
    unwrap(api.c[":target"].db[":db"].view.$get({ ...dbParam(target, db), query: viewQuery(ref) })),
  routine: (target: string, db: string, ref: RoutineRef) =>
    unwrap(
      api.c[":target"].db[":db"].routine.$get({
        ...dbParam(target, db),
        query: routineQuery(ref),
      }),
    ),
  routineStatement: (target: string, db: string, request: RoutineStatementRequest) =>
    unwrap(
      api.c[":target"].db[":db"].routine.statement.$post({
        ...dbParam(target, db),
        json: request,
      }),
    ),
  routineRun: (target: string, db: string, request: RoutineRunRequest) =>
    unwrap(
      api.c[":target"].db[":db"].routine.run.$post({ ...dbParam(target, db), json: request }),
    ),
  viewRefresh: (target: string, db: string, request: ViewRefreshRequest) =>
    unwrap(
      api.c[":target"].db[":db"].view.refresh.$post({ ...dbParam(target, db), json: request }),
    ),
  definitionPreview: (target: string, db: string, request: DefinitionOpRequest) =>
    unwrap(
      api.c[":target"].db[":db"].definitions.preview.$post({
        ...dbParam(target, db),
        json: request,
      }),
    ),
  definitionApply: (target: string, db: string, request: DefinitionOpRequest) =>
    unwrap(
      api.c[":target"].db[":db"].definitions.apply.$post({
        ...dbParam(target, db),
        json: request,
      }),
    ),
  overview: (target: string, db: string, schema: string | null) =>
    unwrap(
      api.c[":target"].db[":db"].overview.$get({
        ...dbParam(target, db),
        query: schema === null ? {} : { schema },
      }),
    ),
  routinesSummary: (target: string, db: string, schema: string | null, bodies: boolean) =>
    unwrap(
      api.c[":target"].db[":db"]["routines-summary"].$get({
        ...dbParam(target, db),
        query: { ...(schema === null ? {} : { schema }), bodies: bodies ? "true" : "false" },
      }),
    ),
};

/** Under the database's data key, so M4's `refreshDatabase` reaches them after any change. */
export const definitionKeys = {
  all: (target: string, db: string) => [...dataKeys.db(target, db), "definitions"] as const,
  view: (target: string, db: string, ref: TableRef) =>
    [...definitionKeys.all(target, db), "view", ref.schema, ref.table] as const,
  routine: (target: string, db: string, ref: RoutineRef) =>
    [
      ...definitionKeys.all(target, db),
      "routine",
      ref.schema,
      ref.kind,
      ref.name,
      ref.args,
    ] as const,
  statement: (target: string, db: string, request: RoutineStatementRequest | null) =>
    [...definitionKeys.all(target, db), "statement", request] as const,
  overview: (target: string, db: string, schema: string | null) =>
    [...definitionKeys.all(target, db), "overview", schema] as const,
  routinesSummary: (target: string, db: string, schema: string | null, bodies: boolean) =>
    [...definitionKeys.all(target, db), "routines-summary", schema, bodies] as const,
};

/** Null schema or args in a key ("the default", "the only one") can name the dropped object. */
const sameOrUnset = (key: unknown, value: string | null) =>
  key === null || value === null || key === value;

/**
 * Matches the details queries of the object a drop removes. They are forgotten rather than
 * refetched, so the screen still showing the object doesn't ask for it once it's gone.
 */
export function droppedObjectKey(target: string, db: string, request: DefinitionOpRequest) {
  const all = definitionKeys.all(target, db);
  const at = all.length;
  return (key: readonly unknown[]): boolean => {
    if (request.op !== "drop" || request.name === null) return false;
    if (all.some((part, index) => key[index] !== part)) return false;
    const isView = request.kind === "view" || request.kind === "materialized_view";
    if (isView) {
      const [kind, schema, name] = key.slice(at);
      return kind === "view" && sameOrUnset(schema, request.schema) && name === request.name;
    }
    return (
      key[at] === "routine" &&
      sameOrUnset(key[at + 1], request.schema) &&
      key[at + 2] === request.kind &&
      key[at + 3] === request.name &&
      sameOrUnset(key[at + 4], request.args)
    );
  };
}

export function useView(target: string, db: string, ref: TableRef) {
  return useQuery({
    queryKey: definitionKeys.view(target, db, ref),
    queryFn: () => definitionRequests.view(target, db, ref),
    retry: retryUnlessClientError,
  });
}

export function useRoutine(target: string, db: string, ref: RoutineRef) {
  return useQuery({
    queryKey: definitionKeys.routine(target, db, ref),
    queryFn: () => definitionRequests.routine(target, db, ref),
    retry: retryUnlessClientError,
  });
}

/** Every table, column and key of the database or schema, for the diagram and the print. */
export function useOverview(target: string, db: string, schema: string | null) {
  return useQuery({
    queryKey: definitionKeys.overview(target, db, schema),
    queryFn: () => definitionRequests.overview(target, db, schema),
    retry: retryUnlessClientError,
  });
}

export function useRoutinesSummary(
  target: string,
  db: string,
  schema: string | null,
  bodies: boolean,
) {
  return useQuery({
    queryKey: definitionKeys.routinesSummary(target, db, schema, bodies),
    queryFn: () => definitionRequests.routinesSummary(target, db, schema, bodies),
    retry: retryUnlessClientError,
  });
}

/** The statement a run would send; null while the form has nothing to ask about. */
export function useRoutineStatement(
  target: string,
  db: string,
  request: RoutineStatementRequest | null,
) {
  return useQuery({
    queryKey: definitionKeys.statement(target, db, request),
    queryFn: () => {
      if (request === null) throw new Error("No routine call to build.");
      return definitionRequests.routineStatement(target, db, request);
    },
    enabled: request !== null,
    placeholderData: keepPreviousData,
    retry: retryUnlessClientError,
  });
}

/**
 * A procedure can change anything in the database, DDL included, so a run refreshes the object
 * lists as well as the data cached for it.
 */
export function useRoutineRun(target: string, db: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (request: RoutineRunRequest) => definitionRequests.routineRun(target, db, request),
    // Not awaited: the results show at once while the caches refetch.
    onSuccess: () => void refreshDatabase(client, target, db),
    // The routine's details and statement sit under the database's data key, so after a 409
    // stale_design (the routine changed since its statement was shown) the form shows the
    // routine as it is now and the statement a new run would send.
    onError: () => void client.invalidateQueries({ queryKey: dataKeys.db(target, db) }),
  });
}

export function useViewRefresh(target: string, db: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (request: ViewRefreshRequest) =>
      definitionRequests.viewRefresh(target, db, request),
    onSettled: () => client.invalidateQueries({ queryKey: dataKeys.db(target, db) }),
  });
}

export function useDefinitionPreview(target: string, db: string) {
  return useMutation({
    mutationFn: (request: DefinitionOpRequest) =>
      definitionRequests.definitionPreview(target, db, request),
  });
}

export function useDefinitionApply(target: string, db: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (request: DefinitionOpRequest) =>
      definitionRequests.definitionApply(target, db, request),
    onSuccess: (_result, request) => {
      const dropped = droppedObjectKey(target, db, request);
      client.removeQueries({ predicate: (query) => dropped(query.queryKey) });
    },
    onSettled: () => refreshDatabase(client, target, db),
  });
}
