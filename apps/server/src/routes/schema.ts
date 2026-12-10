import {
  databaseOpRequestSchema,
  designApplyRequestSchema,
  designPreviewRequestSchema,
  schemaOpRequestSchema,
  tableOpRequestSchema,
  triggerOpRequestSchema,
} from "@dpilot/shared";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { SchemaService } from "../schema/service.ts";
import { invalidRequest } from "./validation.ts";

const name = z.string().min(1).max(128);
const targetParam = z.object({ target: z.string() });
const dbParam = z.object({ target: z.string(), db: name });
const tableQuery = z.object({ schema: name.optional(), table: name });

function refOf(query: { schema?: string | undefined; table: string }) {
  return { schema: query.schema ?? null, table: query.table };
}

export function schemaRoutes(schema: SchemaService) {
  return new Hono()
    .get(
      "/:target/db/:db/design",
      zValidator("param", dbParam, invalidRequest),
      zValidator("query", tableQuery, invalidRequest),
      async (c) => {
        const { target, db } = c.req.valid("param");
        return c.json(await schema.design(target, db, refOf(c.req.valid("query"))));
      },
    )
    .get(
      "/:target/db/:db/design/ddl",
      zValidator("param", dbParam, invalidRequest),
      zValidator("query", tableQuery, invalidRequest),
      async (c) => {
        const { target, db } = c.req.valid("param");
        return c.json({ ddl: await schema.ddl(target, db, refOf(c.req.valid("query"))) });
      },
    )
    .get(
      "/:target/db/:db/schema-options",
      zValidator("param", dbParam, invalidRequest),
      async (c) => {
        const { target, db } = c.req.valid("param");
        return c.json(await schema.options(target, db));
      },
    )
    .post(
      "/:target/db/:db/design/preview",
      zValidator("param", dbParam, invalidRequest),
      zValidator("json", designPreviewRequestSchema, invalidRequest),
      async (c) => {
        const { target, db } = c.req.valid("param");
        return c.json(await schema.preview(target, db, c.req.valid("json")));
      },
    )
    .post(
      "/:target/db/:db/design/apply",
      zValidator("param", dbParam, invalidRequest),
      zValidator("json", designApplyRequestSchema, invalidRequest),
      async (c) => {
        const { target, db } = c.req.valid("param");
        return c.json(await schema.apply(target, db, c.req.valid("json")));
      },
    )
    .post(
      "/:target/db/:db/table/preview",
      zValidator("param", dbParam, invalidRequest),
      zValidator("json", tableOpRequestSchema, invalidRequest),
      async (c) => {
        const { target, db } = c.req.valid("param");
        return c.json(await schema.tablePreview(target, db, c.req.valid("json")));
      },
    )
    .post(
      "/:target/db/:db/table/apply",
      zValidator("param", dbParam, invalidRequest),
      zValidator("json", tableOpRequestSchema, invalidRequest),
      async (c) => {
        const { target, db } = c.req.valid("param");
        return c.json(await schema.tableApply(target, db, c.req.valid("json")));
      },
    )
    .post(
      "/:target/databases/preview",
      zValidator("param", targetParam, invalidRequest),
      zValidator("json", databaseOpRequestSchema, invalidRequest),
      async (c) => {
        const { target } = c.req.valid("param");
        return c.json(await schema.databasePreview(target, c.req.valid("json")));
      },
    )
    .post(
      "/:target/databases/apply",
      zValidator("param", targetParam, invalidRequest),
      zValidator("json", databaseOpRequestSchema, invalidRequest),
      async (c) => {
        const { target } = c.req.valid("param");
        return c.json(await schema.databaseApply(target, c.req.valid("json")));
      },
    )
    .post(
      "/:target/db/:db/schemas/preview",
      zValidator("param", dbParam, invalidRequest),
      zValidator("json", schemaOpRequestSchema, invalidRequest),
      async (c) => {
        const { target, db } = c.req.valid("param");
        return c.json(await schema.schemaPreview(target, db, c.req.valid("json")));
      },
    )
    .post(
      "/:target/db/:db/schemas/apply",
      zValidator("param", dbParam, invalidRequest),
      zValidator("json", schemaOpRequestSchema, invalidRequest),
      async (c) => {
        const { target, db } = c.req.valid("param");
        return c.json(await schema.schemaApply(target, db, c.req.valid("json")));
      },
    )
    .post(
      "/:target/db/:db/triggers/preview",
      zValidator("param", dbParam, invalidRequest),
      zValidator("json", triggerOpRequestSchema, invalidRequest),
      async (c) => {
        const { target, db } = c.req.valid("param");
        return c.json(await schema.triggerPreview(target, db, c.req.valid("json")));
      },
    )
    .post(
      "/:target/db/:db/triggers/apply",
      zValidator("param", dbParam, invalidRequest),
      zValidator("json", triggerOpRequestSchema, invalidRequest),
      async (c) => {
        const { target, db } = c.req.valid("param");
        return c.json(await schema.triggerApply(target, db, c.req.valid("json")));
      },
    );
}
