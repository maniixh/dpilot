import {
  definitionOpRequestSchema,
  routineKindSchema,
  routineRunRequestSchema,
  routineStatementRequestSchema,
  viewRefreshRequestSchema,
} from "@dpilot/shared";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { DefinitionsService } from "../schema/definitions-service.ts";
import { invalidRequest } from "./validation.ts";

const name = z.string().min(1).max(128);
const dbParam = z.object({ target: z.string(), db: name });
const viewQuery = z.object({ schema: name.optional(), name }).strict();
const overviewQuery = z.object({ schema: name.optional() }).strict();
const summaryQuery = z
  .object({ schema: name.optional(), bodies: z.enum(["true", "false"]).optional() })
  .strict();
const routineQuery = z
  .object({
    schema: name.optional(),
    kind: routineKindSchema,
    name,
    args: z.string().max(4096).optional(),
  })
  .strict();

export function definitionRoutes(definitions: DefinitionsService) {
  return new Hono()
    .get(
      "/:target/db/:db/overview",
      zValidator("param", dbParam, invalidRequest),
      zValidator("query", overviewQuery, invalidRequest),
      async (c) => {
        const { target, db } = c.req.valid("param");
        const { schema } = c.req.valid("query");
        return c.json(await definitions.overview(target, db, schema ?? null));
      },
    )
    .get(
      "/:target/db/:db/routines-summary",
      zValidator("param", dbParam, invalidRequest),
      zValidator("query", summaryQuery, invalidRequest),
      async (c) => {
        const { target, db } = c.req.valid("param");
        const { schema, bodies } = c.req.valid("query");
        return c.json(
          await definitions.routinesSummary(target, db, schema ?? null, bodies === "true"),
        );
      },
    )
    .get(
      "/:target/db/:db/view",
      zValidator("param", dbParam, invalidRequest),
      zValidator("query", viewQuery, invalidRequest),
      async (c) => {
        const { target, db } = c.req.valid("param");
        const query = c.req.valid("query");
        const ref = { schema: query.schema ?? null, table: query.name };
        return c.json(await definitions.view(target, db, ref));
      },
    )
    .get(
      "/:target/db/:db/routine",
      zValidator("param", dbParam, invalidRequest),
      zValidator("query", routineQuery, invalidRequest),
      async (c) => {
        const { target, db } = c.req.valid("param");
        const query = c.req.valid("query");
        const ref = {
          schema: query.schema ?? null,
          kind: query.kind,
          name: query.name,
          args: query.args ?? null,
        };
        return c.json(await definitions.routine(target, db, ref));
      },
    )
    .post(
      "/:target/db/:db/routine/statement",
      zValidator("param", dbParam, invalidRequest),
      zValidator("json", routineStatementRequestSchema, invalidRequest),
      async (c) => {
        const { target, db } = c.req.valid("param");
        return c.json(await definitions.routineStatement(target, db, c.req.valid("json")));
      },
    )
    .post(
      "/:target/db/:db/routine/run",
      zValidator("param", dbParam, invalidRequest),
      zValidator("json", routineRunRequestSchema, invalidRequest),
      async (c) => {
        const { target, db } = c.req.valid("param");
        return c.json(await definitions.routineRun(target, db, c.req.valid("json")));
      },
    )
    .post(
      "/:target/db/:db/view/refresh",
      zValidator("param", dbParam, invalidRequest),
      zValidator("json", viewRefreshRequestSchema, invalidRequest),
      async (c) => {
        const { target, db } = c.req.valid("param");
        return c.json(await definitions.viewRefresh(target, db, c.req.valid("json")));
      },
    )
    .post(
      "/:target/db/:db/definitions/preview",
      zValidator("param", dbParam, invalidRequest),
      zValidator("json", definitionOpRequestSchema, invalidRequest),
      async (c) => {
        const { target, db } = c.req.valid("param");
        return c.json(await definitions.definitionPreview(target, db, c.req.valid("json")));
      },
    )
    .post(
      "/:target/db/:db/definitions/apply",
      zValidator("param", dbParam, invalidRequest),
      zValidator("json", definitionOpRequestSchema, invalidRequest),
      async (c) => {
        const { target, db } = c.req.valid("param");
        return c.json(await definitions.definitionApply(target, db, c.req.valid("json")));
      },
    );
}
