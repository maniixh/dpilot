import { z } from "zod";
import { tableRefSchema } from "./data.ts";

export const SCHEMA_LIMITS = {
  columns: 1000,
  indexes: 64,
  foreignKeys: 64,
  checks: 64,
  expressionBytes: 65536,
} as const;

const nameSchema = z.string().min(1).max(128);
const expressionSchema = z
  .string()
  .refine(
    (text) => new TextEncoder().encode(text).length <= SCHEMA_LIMITS.expressionBytes,
    "Expression is too long",
  );
const nullableExpressionSchema = expressionSchema.nullable();

export const defaultValueSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none") }).strict(),
  z.object({ kind: z.literal("null") }).strict(),
  z.object({ kind: z.literal("literal"), text: z.string() }).strict(),
  z.object({ kind: z.literal("expression"), sql: expressionSchema }).strict(),
]);
export type DefaultValue = z.infer<typeof defaultValueSchema>;

export const autoIncrementSchema = z.enum([
  "none",
  "auto_increment",
  "identity_always",
  "identity_by_default",
  "sequence",
]);
export type AutoIncrement = z.infer<typeof autoIncrementSchema>;

export const fkActionSchema = z.enum([
  "no_action",
  "restrict",
  "cascade",
  "set_null",
  "set_default",
]);
export type FkAction = z.infer<typeof fkActionSchema>;

export const indexPartSchema = z.union([
  z
    .object({
      column: nameSchema,
      direction: z.enum(["asc", "desc"]),
      length: z.number().int().min(1).nullable(),
    })
    .strict(),
  z.object({ expression: expressionSchema }).strict(),
]);
export type IndexPart = z.infer<typeof indexPartSchema>;

const generatedSchema = z
  .object({ kind: z.enum(["stored", "virtual"]), expression: expressionSchema })
  .strict();

const columnFields = {
  name: nameSchema,
  type: z.string().min(1).max(256),
  nullable: z.boolean(),
  default: defaultValueSchema,
  comment: z.string(),
  collation: z.string().nullable(),
  generated: generatedSchema.nullable(),
  autoIncrement: autoIncrementSchema,
  onUpdate: z.string().nullable(),
  invisible: z.boolean(),
};

export const columnDesignSchema = z
  .object({ ...columnFields, editable: z.boolean(), reason: z.string().nullable() })
  .strict();
export type ColumnDesign = z.infer<typeof columnDesignSchema>;

export const indexMethodSchema = z.enum([
  "btree",
  "hash",
  "gin",
  "gist",
  "brin",
  "fulltext",
  "spatial",
]);

const indexFields = {
  name: nameSchema,
  unique: z.boolean(),
  method: indexMethodSchema,
  parts: z.array(indexPartSchema).min(1).max(64),
  predicate: nullableExpressionSchema,
  fulltextConfig: z.string().nullable(),
};

export const indexDesignSchema = z
  .object({ ...indexFields, editable: z.boolean(), reason: z.string().nullable() })
  .strict();
export type IndexDesign = z.infer<typeof indexDesignSchema>;

export const primaryKeyDesignSchema = z
  .object({ name: nameSchema.nullable(), columns: z.array(nameSchema).min(1).max(64) })
  .strict();
export type PrimaryKeyDesign = z.infer<typeof primaryKeyDesignSchema>;

const checkFields = { name: nameSchema, expression: expressionSchema };
export const checkDesignSchema = z
  .object({ ...checkFields, editable: z.boolean(), reason: z.string().nullable() })
  .strict();
export type CheckDesign = z.infer<typeof checkDesignSchema>;

const foreignKeyFields = {
  name: nameSchema,
  columns: z.array(nameSchema).min(1).max(64),
  refSchema: nameSchema.nullable(),
  refTable: nameSchema,
  refColumns: z.array(nameSchema).min(1).max(64),
  onDelete: fkActionSchema,
  onUpdate: fkActionSchema,
};
export const foreignKeyDesignSchema = z
  .object({ ...foreignKeyFields, editable: z.boolean(), reason: z.string().nullable() })
  .strict();
export type ForeignKeyDesign = z.infer<typeof foreignKeyDesignSchema>;

export const incomingForeignKeySchema = z
  .object({
    name: nameSchema,
    fromSchema: nameSchema.nullable(),
    fromTable: nameSchema,
    columns: z.array(nameSchema),
    refColumns: z.array(nameSchema),
  })
  .strict();
export type IncomingForeignKey = z.infer<typeof incomingForeignKeySchema>;

const triggerFields = {
  name: nameSchema,
  timing: z.enum(["before", "after", "instead_of"]),
  events: z
    .array(z.enum(["insert", "update", "delete", "truncate"]))
    .min(1)
    .max(4),
  level: z.enum(["row", "statement"]),
  when: nullableExpressionSchema,
  body: expressionSchema,
};

export const triggerDesignSchema = z
  .object({
    ...triggerFields,
    functionName: z.string().nullable(),
    managed: z.boolean(),
    editable: z.boolean(),
    reason: z.string().nullable(),
    version: z.string(),
  })
  .strict();
export type TriggerDesign = z.infer<typeof triggerDesignSchema>;

export const triggerInputSchema = z.object(triggerFields).strict();
export type TriggerInput = z.infer<typeof triggerInputSchema>;

export const tableOptionsSchema = z
  .object({
    engine: z.string().nullable(),
    collation: z.string().nullable(),
    autoIncrement: z.string().nullable(),
  })
  .strict();
export type TableOptions = z.infer<typeof tableOptionsSchema>;

export const tableDesignSchema = z
  .object({
    ref: tableRefSchema,
    comment: z.string(),
    options: tableOptionsSchema,
    columns: z.array(columnDesignSchema),
    primaryKey: primaryKeyDesignSchema.nullable(),
    indexes: z.array(indexDesignSchema),
    checks: z.array(checkDesignSchema),
    foreignKeys: z.array(foreignKeyDesignSchema),
    incomingForeignKeys: z.array(incomingForeignKeySchema),
    triggers: z.array(triggerDesignSchema),
    version: z.string(),
  })
  .strict();
export type TableDesign = z.infer<typeof tableDesignSchema>;

const originalName = { originalName: nameSchema.nullable() };

export const draftColumnSchema = z
  .object({
    ...columnFields,
    ...originalName,
    using: z.string().nullable(),
    after: z.union([z.literal("first"), nameSchema]).nullable(),
  })
  .strict();
export type DraftColumn = z.infer<typeof draftColumnSchema>;

export const draftIndexSchema = z.object({ ...indexFields, ...originalName }).strict();
export type DraftIndex = z.infer<typeof draftIndexSchema>;

export const draftCheckSchema = z.object({ ...checkFields, ...originalName }).strict();
export type DraftCheck = z.infer<typeof draftCheckSchema>;

export const draftForeignKeySchema = z.object({ ...foreignKeyFields, ...originalName }).strict();
export type DraftForeignKey = z.infer<typeof draftForeignKeySchema>;

export const tableDraftSchema = z
  .object({
    ref: tableRefSchema,
    originalRef: tableRefSchema.nullable(),
    comment: z.string(),
    options: tableOptionsSchema,
    columns: z.array(draftColumnSchema).min(1).max(SCHEMA_LIMITS.columns),
    primaryKey: primaryKeyDesignSchema.nullable(),
    indexes: z.array(draftIndexSchema).max(SCHEMA_LIMITS.indexes),
    checks: z.array(draftCheckSchema).max(SCHEMA_LIMITS.checks),
    foreignKeys: z.array(draftForeignKeySchema).max(SCHEMA_LIMITS.foreignKeys),
  })
  .strict();
export type TableDraft = z.infer<typeof tableDraftSchema>;

export const designPreviewRequestSchema = z
  .object({ draft: tableDraftSchema, version: z.string().nullable() })
  .strict();
export type DesignPreviewRequest = z.infer<typeof designPreviewRequestSchema>;

export const designApplyRequestSchema = z
  .object({ draft: tableDraftSchema, version: z.string().nullable(), confirmed: z.boolean() })
  .strict();
export type DesignApplyRequest = z.infer<typeof designApplyRequestSchema>;

export const schemaPreviewSchema = z
  .object({
    statements: z.array(z.string()),
    warnings: z.array(z.string()),
    destructive: z.boolean(),
    destructiveReasons: z.array(z.string()),
  })
  .strict();
export type SchemaPreview = z.infer<typeof schemaPreviewSchema>;

export const applyResultSchema = z.object({ applied: z.array(z.string()) }).strict();
export type ApplyResult = z.infer<typeof applyResultSchema>;

export const tableOpSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("rename"), to: nameSchema }).strict(),
  z.object({ kind: z.literal("truncate") }).strict(),
  z.object({ kind: z.literal("drop") }).strict(),
]);
export type TableOp = z.infer<typeof tableOpSchema>;

export const tableOpRequestSchema = z
  .object({ ref: tableRefSchema, op: tableOpSchema, confirmed: z.boolean().optional() })
  .strict();
export type TableOpRequest = z.infer<typeof tableOpRequestSchema>;

export const triggerOpRequestSchema = z
  .object({
    ref: tableRefSchema,
    op: z.enum(["create", "replace", "drop"]),
    trigger: triggerInputSchema,
    originalName: nameSchema.nullable(),
    version: z.string().nullable(),
    confirmed: z.boolean().optional(),
  })
  .strict();
export type TriggerOpRequest = z.infer<typeof triggerOpRequestSchema>;

export const databaseOpSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("create"),
      name: nameSchema,
      charset: z.string().nullable(),
      collation: z.string().nullable(),
      encoding: z.string().nullable(),
      locale: z.string().nullable(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("alter"),
      name: nameSchema,
      charset: z.string().nullable(),
      collation: z.string().nullable(),
    })
    .strict(),
  z.object({ kind: z.literal("rename"), name: nameSchema, to: nameSchema }).strict(),
  z
    .object({
      kind: z.literal("drop"),
      name: nameSchema,
      confirmName: nameSchema,
      force: z.boolean(),
    })
    .strict(),
]);
export type DatabaseOp = z.infer<typeof databaseOpSchema>;

export const schemaOpSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("create"), name: nameSchema }).strict(),
  z.object({ kind: z.literal("rename"), name: nameSchema, to: nameSchema }).strict(),
  z.object({ kind: z.literal("drop"), name: nameSchema, confirmName: nameSchema }).strict(),
]);
export type SchemaOp = z.infer<typeof schemaOpSchema>;

export const databaseOpRequestSchema = z
  .object({ op: databaseOpSchema, confirmed: z.boolean().optional() })
  .strict();
export type DatabaseOpRequest = z.infer<typeof databaseOpRequestSchema>;

export const schemaOpRequestSchema = z
  .object({ op: schemaOpSchema, confirmed: z.boolean().optional() })
  .strict();
export type SchemaOpRequest = z.infer<typeof schemaOpRequestSchema>;

export const schemaFeaturesSchema = z
  .object({
    columnPosition: z.boolean(),
    checks: z.boolean(),
    renameColumn: z.boolean(),
    virtualGenerated: z.boolean(),
    nullsNotDistinct: z.boolean(),
    dropDatabaseForce: z.boolean(),
  })
  .strict();
export type SchemaFeatures = z.infer<typeof schemaFeaturesSchema>;

export const schemaOptionsSchema = z
  .object({
    engines: z.array(z.string()),
    charsets: z.array(z.object({ name: z.string(), defaultCollation: z.string() }).strict()),
    collations: z.array(z.object({ name: z.string(), charset: z.string().nullable() }).strict()),
    types: z.array(z.string()),
    fulltextConfigs: z.array(z.string()),
    features: schemaFeaturesSchema,
  })
  .strict();
export type SchemaOptions = z.infer<typeof schemaOptionsSchema>;

export type SchemaErrorCode =
  | "invalid_request"
  | "read_only"
  | "not_found"
  | "stale_design"
  | "confirmation_required"
  | "unsupported"
  | "ddl_failed";

export interface DdlFailure {
  error: "ddl_failed";
  message: string;
  statement: string;
  applied: string[];
  notRun: string[];
}
