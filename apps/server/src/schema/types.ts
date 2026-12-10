import type {
  ApplyResult,
  DdlFailure,
  RoutineDetails,
  RoutineKind,
  RoutineRef,
  RoutinesSummary,
  SchemaErrorCode,
  SchemaOptions,
  SchemaOverview,
  TableDesign,
  TableRef,
  ViewDetails,
} from "@dpilot/shared";
import type { LiteralMode } from "./literals.ts";

export class SchemaError extends Error {
  override name = "SchemaError";
  constructor(
    readonly code: SchemaErrorCode,
    message: string,
    /** Set on `confirmation_required`: the statements that need confirming. */
    readonly statements: string[] | null = null,
    /** Set on `ddl_failed`: what ran and what did not. */
    readonly failure: DdlFailure | null = null,
    readonly reason: string | null = null,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

/** The routine a PostgreSQL replace must keep: its identity arguments may not change. */
export interface DefinitionGuard {
  schema: string;
  kind: RoutineKind;
  name: string;
  args: string;
}

/** Reads one engine's catalog and runs the statements the builders produced. */
export interface SchemaAdapter {
  design(db: string, ref: TableRef): Promise<TableDesign>;
  ddl(db: string, ref: TableRef): Promise<string>;
  options(db: string): Promise<SchemaOptions>;
  literalMode(db: string): Promise<LiteralMode>;
  /** Throws `SchemaError("ddl_failed")` with `applied` and `notRun` filled in. */
  run(db: string, statements: string[], atomic: boolean): Promise<ApplyResult>;
  /** Existing user-defined type names in `schema` (Postgres); empty elsewhere. */
  userTypes(db: string, schema: string | null): Promise<Set<string>>;
  /** Triggers (any table) that call the function `name` in the ref's schema; 0 on MySQL. */
  functionUsers(db: string, ref: TableRef, name: string): Promise<number>;
  managedFunctionNames(db: string, ref: TableRef): Promise<Set<string>>;
  /** Throws `SchemaError("not_found")` when there is no such routine (or overload). */
  routine(db: string, ref: RoutineRef): Promise<RoutineDetails>;
  /** Throws `SchemaError("not_found")` when there is no such view or materialized view. */
  view(db: string, ref: TableRef): Promise<ViewDetails>;
  /** PostgreSQL identity argument lists of every overload of `name`; `[]` on MySQL. */
  routineIdentities(db: string, schema: string, kind: RoutineKind, name: string): Promise<string[]>;
  /**
   * Runs view and routine definition statements, each of which must be exactly one statement.
   * Every statement is first sent with one dummy parameter it doesn't use, relying on the server
   * refusing to bind it (so nothing runs); text the server won't prepare as a single statement is
   * refused with `invalid_request` before any statement runs, and any other preflight error is
   * the engine's, with nothing run. Text with a placeholder of its own lets the server bind the
   * parameter, so it may have run; that is refused with `invalid_request` too. Then:
   * - PostgreSQL runs them in one transaction (`atomic` is ignored). A result that still shows
   *   several statements rolls back with `invalid_request`. With a guard, the run must rewrite
   *   the guarded overload and keep the set of overloads, or it rolls back with
   *   `invalid_request`.
   * - MySQL runs them as `run` does; `guard` is unused.
   */
  runDefinition(
    db: string,
    statements: string[],
    atomic: boolean,
    guard: DefinitionGuard | null,
  ): Promise<ApplyResult>;
  /**
   * Every table and view of the database (MySQL, `schema` null) or schema (PostgreSQL) with its
   * columns, keys and comments, in a fixed number of catalog queries. Past `M5_LIMITS` it
   * throws `SchemaError("unsupported")` before reading any columns.
   */
  overview(db: string, schema: string | null): Promise<SchemaOverview>;
  /** Views with their definitions and routines with their signatures; bodies only if asked. */
  routinesSummary(db: string, schema: string | null, bodies: boolean): Promise<RoutinesSummary>;
  /** Closes the client bound to `db`, if any, leaving other databases' clients open. */
  closeDatabase(db: string): Promise<void>;
  close(): Promise<void>;
}
