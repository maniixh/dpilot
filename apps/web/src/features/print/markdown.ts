import type {
  FkAction,
  OverviewColumn,
  OverviewForeignKey,
  OverviewTable,
  RoutinesSummary,
  SchemaOverview,
} from "@dpilot/shared";

export type SummaryView = RoutinesSummary["views"][number];
export type SummaryRoutine = RoutinesSummary["routines"][number];

/** One table of the print: its own FKs, the FKs that point at it, and its FK columns. */
export interface PrintTable {
  table: OverviewTable;
  outgoing: OverviewForeignKey[];
  incoming: OverviewForeignKey[];
  fkColumns: ReadonlySet<string>;
}

/** The base tables of the overview (views have their own section), with their FKs. */
export function printTables(overview: SchemaOverview): PrintTable[] {
  return overview.tables
    .filter((table) => table.kind === "table")
    .map((table) => {
      const outgoing = overview.foreignKeys.filter(
        (fk) => fk.schema === table.schema && fk.table === table.name,
      );
      // MySQL leaves refSchema null for the same database.
      const incoming = overview.foreignKeys.filter(
        (fk) => (fk.refSchema ?? fk.schema) === table.schema && fk.refTable === table.name,
      );
      const fkColumns = new Set(outgoing.flatMap((fk) => fk.columns));
      return { table, outgoing, incoming, fkColumns };
    });
}

/** "PK" (with its position in a composite key), "FK", or both. */
export function keyMarker(entry: PrintTable, column: OverviewColumn): string {
  const keyLength = entry.table.columns.filter((each) => each.pk !== null).length;
  const marks: string[] = [];
  if (column.pk !== null) marks.push(keyLength > 1 ? `PK ${column.pk}` : "PK");
  if (entry.fkColumns.has(column.name)) marks.push("FK");
  return marks.join(", ");
}

export function indexKind(index: OverviewTable["indexes"][number]): string | null {
  return index.primary ? "primary key" : index.unique ? "unique" : null;
}

const actionText = (action: FkAction) => action.replace("_", " ");

export function fkActions(fk: OverviewForeignKey): string {
  return `on delete ${actionText(fk.onDelete)}, on update ${actionText(fk.onUpdate)}`;
}

/** The referenced table, qualified when it lives in another schema or database. */
export function refTableName(overview: SchemaOverview, fk: OverviewForeignKey): string {
  const schema = fk.refSchema ?? overview.schema;
  return schema === overview.schema ? fk.refTable : `${schema}.${fk.refTable}`;
}

export function routineKindLabel(routine: SummaryRoutine): string {
  return routine.ref.kind === "function" ? "Function" : "Procedure";
}

export function routineSignature(routine: SummaryRoutine): string {
  return `${routine.ref.name}(${routine.signature})`;
}

/** Incoming FKs come from the overview, which covers only the printed schema or database. */
export function referencedByNote(overview: SchemaOverview): string {
  const scope = overview.schema === null ? "database" : "schema";
  return `Only references from this ${scope} are listed.`;
}

/** MySQL reports a view's query and a routine's body, not the CREATE statement. */
export function definitionNote(overview: SchemaOverview, what: "view" | "routine"): string | null {
  if (overview.schema !== null) return null;
  return what === "view"
    ? "Query only, as the server reports it."
    : "Body only, as the server reports it.";
}

/** `YYYY-MM-DD HH:MM`, local time. */
export function generatedText(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function printTitle(overview: SchemaOverview): string {
  return overview.schema === null ? overview.db : `${overview.db} · ${overview.schema}`;
}

const REFUSED = '\\/:*?"<>|';

/** `<db>[-<schema>]-schema.md`, with characters file systems refuse (and controls) as `_`. */
export function markdownFileName(db: string, schema: string | null): string {
  const base = schema === null ? db : `${db}-${schema}`;
  const safe = [...base].map((char) => (char < " " || REFUSED.includes(char) ? "_" : char));
  return `${safe.join("")}-schema.md`;
}

// Markdown text helpers.

const oneLine = (text: string) => text.replace(/\r\n|\r|\n/g, " ");

const longestRun = (text: string) =>
  Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));

/** Plain text with Markdown's inline syntax escaped, on one line. */
const text = (value: string) => oneLine(value).replace(/[\\`*_~&[\]<>|]/g, "\\$&");

/**
 * Text that starts a block. Leading whitespace is dropped (four spaces would open a code
 * block), and a heading, list or rule marker at its start is escaped.
 */
function paragraph(value: string): string {
  return text(value.trimStart()).replace(/^([#+=-]|\d+(?=[.)]))/, (lead: string) =>
    /^\d/.test(lead) ? `${lead}\\` : `\\${lead}`,
  );
}

/** A code span whose fence is longer than any run of backticks inside. */
function code(value: string): string {
  const line = oneLine(value);
  const fence = "`".repeat(longestRun(line) + 1);
  // CommonMark strips one space from each end when both ends have one, so pad to keep them.
  const edge = /^[` ]|[` ]$/.test(line) && !/^ +$/.test(line);
  const pad = edge ? " " : "";
  return `${fence}${pad}${line}${pad}${fence}`;
}

/** A pipe ends a GFM table cell even inside a code span, so cells escape it. */
const cell = (value: string) => value.replace(/\|/g, "\\|");

const row = (cells: string[]) => `| ${cells.join(" | ")} |`;

function fenced(body: string): string[] {
  const trimmed = body.replace(/\s+$/, "");
  const fence = "`".repeat(Math.max(3, longestRun(trimmed) + 1));
  return [`${fence}sql`, trimmed, fence];
}

const columnList = (columns: readonly string[]) => `(${columns.map(code).join(", ")})`;

interface MarkdownInput {
  /** The server's label. */
  target: string;
  overview: SchemaOverview;
  summary: RoutinesSummary;
  generatedAt: Date;
  bodies: boolean;
}

/** The schema print as Markdown: header, contents, tables, views, then routines. */
export function schemaMarkdown(input: MarkdownInput): string {
  const { overview, summary } = input;
  const tables = printTables(overview);
  const blocks: string[][] = [];
  const add = (...lines: string[]) => blocks.push(lines);

  add(`# ${text(printTitle(overview))}`);
  add(
    `- Server: ${text(input.target)}, version ${text(overview.serverVersion)}`,
    `- Database: ${code(overview.db)}`,
    ...(overview.schema === null ? [] : [`- Schema: ${code(overview.schema)}`]),
    `- Generated: ${generatedText(input.generatedAt)}`,
  );

  add("## Contents");
  add(
    `- Tables (${tables.length})`,
    ...tables.map((entry) => `  - ${code(entry.table.name)}`),
    `- Views (${summary.views.length})`,
    ...summary.views.map((view) => `  - ${code(view.name)}`),
    `- Routines (${summary.routines.length})`,
    ...summary.routines.map(
      (routine) => `  - ${routineKindLabel(routine)} ${code(routineSignature(routine))}`,
    ),
  );

  add("## Tables");
  if (tables.length === 0) add("None.");
  for (const entry of tables) {
    const { table } = entry;
    add(`### ${code(table.name)}`);
    if (table.comment !== "") add(paragraph(table.comment));
    add("#### Columns");
    add(
      row(["Column", "Type", "Nullable", "Default", "Key", "Comment"]),
      row(Array(6).fill("---")),
      ...table.columns.map((column) =>
        row([
          cell(code(column.name)),
          cell(code(column.type)),
          column.nullable ? "yes" : "no",
          column.default === null ? "" : cell(code(column.default)),
          keyMarker(entry, column),
          text(column.comment),
        ]),
      ),
    );
    if (table.indexes.length > 0) {
      add("#### Indexes");
      add(
        ...table.indexes.map((index) => {
          const kind = indexKind(index);
          const columns = columnList(index.columns);
          return `- ${code(index.name)}: ${kind === null ? columns : `${kind} ${columns}`}`;
        }),
      );
    }
    if (entry.outgoing.length > 0) {
      add("#### References");
      add(
        ...entry.outgoing.map((fk) => {
          const to = `${code(refTableName(overview, fk))} ${columnList(fk.refColumns)}`;
          return `- ${code(fk.name)}: ${columnList(fk.columns)} to ${to}, ${fkActions(fk)}`;
        }),
      );
    }
    if (entry.incoming.length > 0) {
      add("#### Referenced by");
      add(referencedByNote(overview));
      add(
        ...entry.incoming.map((fk) => {
          const from = `${code(fk.table)} ${columnList(fk.columns)}`;
          return `- ${code(fk.name)}: ${from} to ${columnList(fk.refColumns)}, ${fkActions(fk)}`;
        }),
      );
    }
  }

  add("## Views");
  if (summary.views.length === 0) add("None.");
  for (const view of summary.views) {
    add(`### ${code(view.name)}`);
    const comment = viewComment(overview, view);
    if (comment !== "") add(paragraph(comment));
    if (view.materialized) add("Materialized view.");
    if (view.definition.trim() === "") {
      add("The server didn't report a definition.");
    } else {
      const note = definitionNote(overview, "view");
      if (note !== null) add(note);
      add(...fenced(view.definition));
    }
  }

  add("## Routines");
  if (summary.routines.length === 0) add("None.");
  for (const routine of summary.routines) {
    add(`### ${routineKindLabel(routine)} ${code(routine.ref.name)}`);
    add(
      `- Signature: ${code(routineSignature(routine))}`,
      ...(routine.returns === null ? [] : [`- Returns: ${code(routine.returns)}`]),
    );
    if (routine.comment !== "") add(paragraph(routine.comment));
    if (!input.bodies) continue;
    if (routine.definition === null || routine.definition.trim() === "") {
      add("The server didn't report a body.");
    } else {
      const note = definitionNote(overview, "routine");
      if (note !== null) add(note);
      add(...fenced(routine.definition));
    }
  }

  return `${blocks.map((lines) => lines.join("\n")).join("\n\n")}\n`;
}

/** A view's comment comes from the overview, which lists views beside tables. */
export function viewComment(overview: SchemaOverview, view: SummaryView): string {
  const found = overview.tables.find((table) => table.kind !== "table" && table.name === view.name);
  return found?.comment ?? "";
}
