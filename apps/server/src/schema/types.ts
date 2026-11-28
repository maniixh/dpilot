import type { DdlFailure, SchemaErrorCode } from "@dpilot/shared";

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
  ) {
    super(message);
  }
}
