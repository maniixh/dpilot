import { z } from "zod";
import { tableRefSchema } from "./data.ts";
import { fkActionSchema } from "./schema.ts";

export const M5_LIMITS = {
  overviewTables: 2000,
  overviewColumns: 50000,
  definitionBytes: 1_048_576,
  valueBytes: 65_536,
  params: 100,
  /** The statements a run sends: M3's script cap (`MAX_SCRIPT_BYTES`, a circular import). */
  runBytes: 16_777_216,
  erdFocusAbove: 80,
  erdShowAllMax: 400,
  nodeColumns: 30,
} as const;

const byteLength = (text: string) => new TextEncoder().encode(text).length;
const nameSchema = z.string().min(1).max(128);

export const routineKindSchema = z.enum(["procedure", "function"]);
export type RoutineKind = z.infer<typeof routineKindSchema>;

export const routineEntrySchema = z
  .object({
    name: z.string(),
    args: z.string().nullable(),
    /** A PostgreSQL function that returns `trigger`; always false on MySQL. */
    trigger: z.boolean(),
  })
  .strict();
export type RoutineEntry = z.infer<typeof routineEntrySchema>;

export const viewEntrySchema = z.object({ name: z.string(), materialized: z.boolean() }).strict();
export type ViewEntry = z.infer<typeof viewEntrySchema>;

/** `name`, or `name(args)` when the engine reports identity arguments. */
export function routineLabel(entry: Pick<RoutineEntry, "name" | "args">): string {
  return entry.args === null ? entry.name : `${entry.name}(${entry.args})`;
}

export const routineRefSchema = z
  .object({
    schema: nameSchema.nullable(),
    kind: routineKindSchema,
    name: nameSchema,
    args: z.string().max(4096).nullable(),
  })
  .strict();
export type RoutineRef = z.infer<typeof routineRefSchema>;

export const routineParamSchema = z
  .object({
    name: z.string().nullable(),
    mode: z.enum(["in", "out", "inout", "variadic"]),
    type: z.string(),
    default: z.string().nullable(),
  })
  .strict();
export type RoutineParam = z.infer<typeof routineParamSchema>;

export const routineDetailsSchema = z
  .object({
    ref: routineRefSchema,
    params: z.array(routineParamSchema),
    returns: z.string().nullable(),
    returnsSet: z.boolean(),
    returnColumns: z.array(z.object({ name: z.string(), type: z.string() }).strict()).nullable(),
    language: z.string(),
    security: z.enum(["definer", "invoker"]),
    deterministic: z.boolean().nullable(),
    volatility: z.enum(["immutable", "stable", "volatile"]).nullable(),
    dataAccess: z.string().nullable(),
    comment: z.string(),
    owner: z.string(),
    definition: z.string().nullable(),
    definitionNote: z.string().nullable(),
    trigger: z.boolean(),
    managedTrigger: z.boolean(),
    version: z.string(),
  })
  .strict();
export type RoutineDetails = z.infer<typeof routineDetailsSchema>;

export const dependencyEntrySchema = z
  .object({
    kind: z.enum(["table", "view", "materialized_view", "function", "procedure"]),
    schema: z.string().nullable(),
    name: z.string(),
    args: z.string().nullable(),
  })
  .strict();
export type DependencyEntry = z.infer<typeof dependencyEntrySchema>;

export const viewDetailsSchema = z
  .object({
    ref: tableRefSchema,
    materialized: z.boolean(),
    populated: z.boolean().nullable(),
    canRefreshConcurrently: z.boolean(),
    columns: z.array(
      z
        .object({
          name: z.string(),
          type: z.string(),
          nullable: z.boolean(),
          comment: z.string(),
        })
        .strict(),
    ),
    definition: z.string(),
    generated: z.boolean(),
    dependencies: z
      .object({
        uses: z.array(dependencyEntrySchema),
        usedBy: z.array(dependencyEntrySchema),
      })
      .strict()
      .nullable(),
    version: z.string(),
  })
  .strict();
export type ViewDetails = z.infer<typeof viewDetailsSchema>;

export const routineValueSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("value"),
      text: z.string().refine((text) => byteLength(text) <= M5_LIMITS.valueBytes, {
        message: "Value is too long",
      }),
    })
    .strict(),
  z.object({ kind: z.literal("null") }).strict(),
  z.object({ kind: z.literal("default") }).strict(),
]);
export type RoutineValue = z.infer<typeof routineValueSchema>;

/** `values` is aligned to the routine's non-OUT parameters, in order. */
export const routineStatementRequestSchema = z
  .object({
    routine: routineRefSchema,
    values: z.array(routineValueSchema).max(M5_LIMITS.params),
  })
  .strict();
export type RoutineStatementRequest = z.infer<typeof routineStatementRequestSchema>;

export const routineRunRequestSchema = routineStatementRequestSchema
  .extend({
    runId: z.uuid(),
    tab: z.uuid(),
    maxRows: z.number().int().min(1).max(10_000),
    /**
     * The statements the form showed. The server rebuilds them and refuses the run if they
     * differ, so what runs is what was shown. A MySQL procedure sets each INOUT value, calls,
     * then selects the OUT values: at most one statement per value plus two.
     */
    statements: z
      .array(z.string())
      .min(1)
      .max(M5_LIMITS.params + 2)
      .refine(
        (statements) =>
          statements.reduce((total, text) => total + byteLength(text), 0) <= M5_LIMITS.runBytes,
        { message: "The statements are too long" },
      ),
  })
  .strict();
export type RoutineRunRequest = z.infer<typeof routineRunRequestSchema>;

export const viewRefreshRequestSchema = z
  .object({
    ref: tableRefSchema,
    concurrently: z.boolean(),
    runId: z.uuid(),
    tab: z.uuid(),
  })
  .strict();
export type ViewRefreshRequest = z.infer<typeof viewRefreshRequestSchema>;

export const definitionKindSchema = z.enum(["view", "materialized_view", "procedure", "function"]);
export type DefinitionKind = z.infer<typeof definitionKindSchema>;

export const definitionOpRequestSchema = z
  .object({
    op: z.enum(["create", "replace", "drop"]),
    kind: definitionKindSchema,
    schema: nameSchema.nullable(),
    name: nameSchema.nullable(),
    args: z.string().max(4096).nullable(),
    text: z
      .string()
      .refine((text) => byteLength(text) <= M5_LIMITS.definitionBytes, {
        message: "Definition is too long",
      })
      .nullable(),
    version: z.string().nullable(),
    confirmed: z.boolean(),
  })
  .strict()
  .superRefine((request, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: "custom", path: [path], message });
    if (request.op === "create") {
      if (request.text === null) issue("text", "Write the definition to create");
      if (request.name !== null) issue("name", "A new object takes its name from the definition");
    } else if (request.op === "replace") {
      if (request.text === null) issue("text", "Write the new definition");
      if (request.name === null) issue("name", "Choose the object to replace");
      if (request.version === null) issue("version", "Reload the object before replacing it");
    } else {
      if (request.name === null) issue("name", "Choose the object to drop");
      if (request.text !== null) issue("text", "A drop has no definition");
    }
  });
export type DefinitionOpRequest = z.infer<typeof definitionOpRequestSchema>;

export const overviewColumnSchema = z
  .object({
    name: z.string(),
    type: z.string(),
    nullable: z.boolean(),
    default: z.string().nullable(),
    comment: z.string(),
    pk: z.number().int().nullable(),
  })
  .strict();
export type OverviewColumn = z.infer<typeof overviewColumnSchema>;

export const overviewTableSchema = z
  .object({
    schema: z.string().nullable(),
    name: z.string(),
    kind: z.enum(["table", "view", "materialized_view"]),
    comment: z.string(),
    columns: z.array(overviewColumnSchema),
    indexes: z.array(
      z
        .object({
          name: z.string(),
          columns: z.array(z.string()),
          unique: z.boolean(),
          primary: z.boolean(),
        })
        .strict(),
    ),
  })
  .strict();
export type OverviewTable = z.infer<typeof overviewTableSchema>;

export const overviewForeignKeySchema = z
  .object({
    name: z.string(),
    schema: z.string().nullable(),
    table: z.string(),
    columns: z.array(z.string()),
    refSchema: z.string().nullable(),
    refTable: z.string(),
    refColumns: z.array(z.string()),
    onDelete: fkActionSchema,
    onUpdate: fkActionSchema,
  })
  .strict();
export type OverviewForeignKey = z.infer<typeof overviewForeignKeySchema>;

export const schemaOverviewSchema = z
  .object({
    db: z.string(),
    schema: z.string().nullable(),
    serverVersion: z.string(),
    tables: z.array(overviewTableSchema),
    foreignKeys: z.array(overviewForeignKeySchema),
    version: z.string(),
  })
  .strict();
export type SchemaOverview = z.infer<typeof schemaOverviewSchema>;

export const routinesSummarySchema = z
  .object({
    views: z.array(
      z.object({ name: z.string(), materialized: z.boolean(), definition: z.string() }).strict(),
    ),
    routines: z.array(
      z
        .object({
          ref: routineRefSchema,
          /** The parameter list as text, e.g. `IN min_total decimal(10,2), OUT how_many int`. */
          signature: z.string(),
          returns: z.string().nullable(),
          comment: z.string(),
          definition: z.string().nullable(),
        })
        .strict(),
    ),
  })
  .strict();
export type RoutinesSummary = z.infer<typeof routinesSummarySchema>;
