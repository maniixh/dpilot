import { describe, expect, test } from "bun:test";
import { ApiError } from "../../api/client.ts";
import { describeSchemaError } from "./failure.ts";

describe("describeSchemaError", () => {
  test("stale_design becomes a stale failure", () => {
    const error = new ApiError(409, "stale_design", "The table changed.");
    expect(describeSchemaError(error)).toEqual({ kind: "stale", text: "The table changed." });
  });

  test("ddl_failed carries the statement, what ran and what did not", () => {
    const body = {
      error: "ddl_failed",
      message: "Duplicate column name 'a'",
      statement: "ALTER TABLE t ADD a int",
      applied: ["ALTER TABLE t DROP b"],
      notRun: ["ALTER TABLE t ADD c int"],
    };
    const failure = describeSchemaError(new ApiError(422, "ddl_failed", body.message, body));
    expect(failure).toEqual({
      kind: "ddl_failed",
      failure: {
        error: "ddl_failed",
        message: body.message,
        statement: body.statement,
        applied: body.applied,
        notRun: body.notRun,
      },
    });
  });

  test("a ddl_failed body of the wrong shape falls back to the message", () => {
    const error = new ApiError(422, "ddl_failed", "Broke", { error: "ddl_failed" });
    expect(describeSchemaError(error)).toEqual({ kind: "message", text: "Broke" });
  });

  test("confirmation_required keeps its statements", () => {
    const body = { error: "confirmation_required", message: "Confirm", statements: ["DROP"] };
    expect(
      describeSchemaError(new ApiError(409, "confirmation_required", "Confirm", body)),
    ).toEqual({ kind: "confirm", text: "Confirm", statements: ["DROP"] });
  });

  test("anything else shows the server's message, or a generic line", () => {
    expect(
      describeSchemaError(new ApiError(403, "read_only", "This connection is read-only.")),
    ).toEqual({ kind: "message", text: "This connection is read-only." });
    expect(describeSchemaError(new Error("boom"))).toEqual({
      kind: "message",
      text: "Dpilot couldn't complete this.",
    });
  });
});
