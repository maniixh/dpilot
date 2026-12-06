import type {
  DatabaseOpRequest,
  DesignApplyRequest,
  DesignPreviewRequest,
  SchemaOpRequest,
  TableOpRequest,
  TableRef,
  TriggerOpRequest,
} from "@dpilot/shared";
import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, unwrap } from "./client.ts";
import { dataKeys } from "./data.ts";
import { explorerKeys, retryUnlessClientError } from "./explorer.ts";

/** Hono's client inserts path params verbatim, so names are encoded here. */
const segment = encodeURIComponent;

const dbParam = (target: string, db: string) => ({
  param: { target: segment(target), db: segment(db) },
});

const tableQuery = (ref: TableRef): { table: string; schema?: string } =>
  ref.schema === null ? { table: ref.table } : { schema: ref.schema, table: ref.table };

export const schemaRequests = {
  design: (target: string, db: string, ref: TableRef) =>
    unwrap(
      api.c[":target"].db[":db"].design.$get({ ...dbParam(target, db), query: tableQuery(ref) }),
    ),
  ddl: (target: string, db: string, ref: TableRef) =>
    unwrap(
      api.c[":target"].db[":db"].design.ddl.$get({
        ...dbParam(target, db),
        query: tableQuery(ref),
      }),
    ),
  options: (target: string, db: string) =>
    unwrap(api.c[":target"].db[":db"]["schema-options"].$get(dbParam(target, db))),
  previewDesign: (target: string, db: string, request: DesignPreviewRequest) =>
    unwrap(
      api.c[":target"].db[":db"].design.preview.$post({ ...dbParam(target, db), json: request }),
    ),
  applyDesign: (target: string, db: string, request: DesignApplyRequest) =>
    unwrap(
      api.c[":target"].db[":db"].design.apply.$post({ ...dbParam(target, db), json: request }),
    ),
  previewTableOp: (target: string, db: string, request: TableOpRequest) =>
    unwrap(
      api.c[":target"].db[":db"].table.preview.$post({ ...dbParam(target, db), json: request }),
    ),
  applyTableOp: (target: string, db: string, request: TableOpRequest) =>
    unwrap(api.c[":target"].db[":db"].table.apply.$post({ ...dbParam(target, db), json: request })),
  previewDatabaseOp: (target: string, request: DatabaseOpRequest) =>
    unwrap(
      api.c[":target"].databases.preview.$post({
        param: { target: segment(target) },
        json: request,
      }),
    ),
  applyDatabaseOp: (target: string, request: DatabaseOpRequest) =>
    unwrap(
      api.c[":target"].databases.apply.$post({ param: { target: segment(target) }, json: request }),
    ),
  previewTriggerOp: (target: string, db: string, request: TriggerOpRequest) =>
    unwrap(
      api.c[":target"].db[":db"].triggers.preview.$post({ ...dbParam(target, db), json: request }),
    ),
  applyTriggerOp: (target: string, db: string, request: TriggerOpRequest) =>
    unwrap(
      api.c[":target"].db[":db"].triggers.apply.$post({ ...dbParam(target, db), json: request }),
    ),
  previewSchemaOp: (target: string, db: string, request: SchemaOpRequest) =>
    unwrap(
      api.c[":target"].db[":db"].schemas.preview.$post({ ...dbParam(target, db), json: request }),
    ),
  applySchemaOp: (target: string, db: string, request: SchemaOpRequest) =>
    unwrap(
      api.c[":target"].db[":db"].schemas.apply.$post({ ...dbParam(target, db), json: request }),
    ),
};

export const schemaKeys = {
  design: (target: string, db: string, ref: TableRef) =>
    [...dataKeys.table(target, db, ref), "design"] as const,
  ddl: (target: string, db: string, ref: TableRef) =>
    [...dataKeys.table(target, db, ref), "ddl"] as const,
  options: (target: string, db: string) => [...dataKeys.db(target, db), "schema-options"] as const,
};

export function useDesign(target: string, db: string, ref: TableRef, enabled = true) {
  return useQuery({
    queryKey: schemaKeys.design(target, db, ref),
    queryFn: () => schemaRequests.design(target, db, ref),
    enabled,
    retry: retryUnlessClientError,
  });
}

export function useDdl(target: string, db: string, ref: TableRef) {
  return useQuery({
    queryKey: schemaKeys.ddl(target, db, ref),
    queryFn: () => schemaRequests.ddl(target, db, ref),
    retry: retryUnlessClientError,
  });
}

export function useSchemaOptions(target: string, db: string, enabled = true) {
  return useQuery({
    queryKey: schemaKeys.options(target, db),
    queryFn: () => schemaRequests.options(target, db),
    enabled,
    staleTime: 60_000,
    retry: retryUnlessClientError,
  });
}

/** Everything a database change can touch: designs, table meta, rows, completion, the explorer. */
export function refreshDatabase(client: QueryClient, target: string, db: string) {
  const base = explorerKeys.target(target);
  return Promise.all([
    client.invalidateQueries({ queryKey: dataKeys.db(target, db) }),
    client.invalidateQueries({ queryKey: [...base, "db", db, "objects"] }),
    client.invalidateQueries({ queryKey: [...base, "db", db, "schemas"] }),
    client.invalidateQueries({ queryKey: [...base, "databases"] }),
  ]);
}

export function usePreviewDesign(target: string, db: string) {
  return useMutation({
    mutationFn: (request: DesignPreviewRequest) =>
      schemaRequests.previewDesign(target, db, request),
  });
}

export function useApplyDesign(target: string, db: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (request: DesignApplyRequest) => schemaRequests.applyDesign(target, db, request),
    onSettled: () => refreshDatabase(client, target, db),
  });
}

/** `preview` returns the statements; `apply` runs them and refreshes what they changed. */
export function useTableOp(target: string, db: string) {
  const client = useQueryClient();
  return {
    preview: useMutation({
      mutationFn: (request: TableOpRequest) => schemaRequests.previewTableOp(target, db, request),
    }),
    apply: useMutation({
      mutationFn: (request: TableOpRequest) => schemaRequests.applyTableOp(target, db, request),
      onSettled: () => refreshDatabase(client, target, db),
    }),
  };
}

export function useSchemaOp(target: string, db: string) {
  const client = useQueryClient();
  return {
    preview: useMutation({
      mutationFn: (request: SchemaOpRequest) => schemaRequests.previewSchemaOp(target, db, request),
    }),
    apply: useMutation({
      mutationFn: (request: SchemaOpRequest) => schemaRequests.applySchemaOp(target, db, request),
      onSettled: () => refreshDatabase(client, target, db),
    }),
  };
}

export function useDatabaseOp(target: string) {
  const client = useQueryClient();
  return {
    preview: useMutation({
      mutationFn: (request: DatabaseOpRequest) => schemaRequests.previewDatabaseOp(target, request),
    }),
    apply: useMutation({
      mutationFn: (request: DatabaseOpRequest) => schemaRequests.applyDatabaseOp(target, request),
      onSettled: () => client.invalidateQueries({ queryKey: explorerKeys.target(target) }),
    }),
  };
}

export function useTriggerOp(target: string, db: string) {
  const client = useQueryClient();
  return {
    preview: useMutation({
      mutationFn: (request: TriggerOpRequest) =>
        schemaRequests.previewTriggerOp(target, db, request),
    }),
    apply: useMutation({
      mutationFn: (request: TriggerOpRequest) => schemaRequests.applyTriggerOp(target, db, request),
      onSettled: () => refreshDatabase(client, target, db),
    }),
  };
}
