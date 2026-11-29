import type {
  ApplyResult,
  DdlFailure,
  SchemaErrorCode,
  SchemaOptions,
  TableDesign,
  TableRef,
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
  /** Closes the client bound to `db`, if any, leaving other databases' clients open. */
  closeDatabase(db: string): Promise<void>;
  close(): Promise<void>;
}
