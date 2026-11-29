import type { DdlFailure } from "@dpilot/shared";
import { z } from "zod";
import { ApiError } from "../../api/client.ts";

const ddlFailureSchema = z.object({
  error: z.literal("ddl_failed"),
  message: z.string(),
  statement: z.string(),
  applied: z.array(z.string()),
  notRun: z.array(z.string()),
});

const confirmSchema = z.object({ statements: z.array(z.string()) });

/** What a schema request's error means for the screen showing it. */
export type SchemaFailure =
  | { kind: "stale"; text: string }
  | { kind: "confirm"; text: string; statements: string[] }
  | { kind: "ddl_failed"; failure: DdlFailure }
  | { kind: "message"; text: string };

const GENERIC = "Dpilot couldn't complete this.";

export function describeSchemaError(error: unknown): SchemaFailure {
  if (!(error instanceof ApiError)) return { kind: "message", text: GENERIC };
  const text = error.message;
  switch (error.code) {
    case "stale_design":
      return { kind: "stale", text };
    case "ddl_failed": {
      const failure = ddlFailureSchema.safeParse(error.body);
      return failure.success
        ? { kind: "ddl_failed", failure: failure.data }
        : { kind: "message", text };
    }
    case "confirmation_required": {
      const confirm = confirmSchema.safeParse(error.body);
      return confirm.success
        ? { kind: "confirm", text, statements: confirm.data.statements }
        : { kind: "message", text };
    }
    default:
      return { kind: "message", text };
  }
}
