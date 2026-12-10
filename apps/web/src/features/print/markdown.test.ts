import { describe, expect, test } from "bun:test";
import type { RoutinesSummary, SchemaOverview } from "@dpilot/shared";
import { markdownFileName, schemaMarkdown } from "./markdown.ts";

const overview: SchemaOverview = {
  db: "shop",
  schema: "public",
  serverVersion: "17.2",
  version: "v1",
  tables: [
    {
      schema: "public",
      name: "customers",
      kind: "table",
      comment: "Customer accounts.",
      columns: [
        { name: "id", type: "integer", nullable: false, default: null, comment: "", pk: 1 },
        {
          name: "email",
          type: "text",
          nullable: true,
          default: null,
          comment: "Login address",
          pk: null,
        },
      ],
      indexes: [
        { name: "customers_pkey", columns: ["id"], unique: true, primary: true },
        { name: "customers_email_key", columns: ["email"], unique: true, primary: false },
      ],
    },
    {
      schema: "public",
      name: "orders",
      kind: "table",
      comment: "",
      columns: [
        { name: "id", type: "bigint", nullable: false, default: null, comment: "", pk: 1 },
        {
          name: "customer_id",
          type: "integer",
          nullable: false,
          default: null,
          comment: "",
          pk: null,
        },
        {
          name: "total",
          type: "numeric(10,2)",
          nullable: false,
          default: "0",
          comment: "Including tax",
          pk: null,
        },
      ],
      indexes: [{ name: "orders_pkey", columns: ["id"], unique: true, primary: true }],
    },
    {
      schema: "public",
      name: "recent_orders",
      kind: "view",
      comment: "Last 30 days",
      columns: [
        { name: "id", type: "bigint", nullable: true, default: null, comment: "", pk: null },
      ],
      indexes: [],
    },
  ],
  foreignKeys: [
    {
      name: "orders_customer_fk",
      schema: "public",
      table: "orders",
      columns: ["customer_id"],
      refSchema: "public",
      refTable: "customers",
      refColumns: ["id"],
      onDelete: "cascade",
      onUpdate: "no_action",
    },
  ],
};

type SummaryRoutine = RoutinesSummary["routines"][number];

const orderTotal: SummaryRoutine = {
  ref: { schema: "public", kind: "function", name: "order_total", args: "o integer" },
  signature: "o integer",
  returns: "numeric",
  comment: "Sum of an order.",
  definition: null,
};

const summary: RoutinesSummary = {
  views: [
    {
      name: "recent_orders",
      materialized: false,
      definition: "CREATE VIEW public.recent_orders AS\n SELECT id FROM public.orders;",
    },
  ],
  routines: [orderTotal],
};

const generatedAt = new Date(2026, 11, 10, 9, 5);

const EXPECTED = `# shop · public

- Server: Local Postgres, version 17.2
- Database: \`shop\`
- Schema: \`public\`
- Generated: 2026-12-10 09:05

## Contents

- Tables (2)
  - \`customers\`
  - \`orders\`
- Views (1)
  - \`recent_orders\`
- Routines (1)
  - Function \`order_total(o integer)\`

## Tables

### \`customers\`

Customer accounts.

#### Columns

| Column | Type | Nullable | Default | Key | Comment |
| --- | --- | --- | --- | --- | --- |
| \`id\` | \`integer\` | no |  | PK |  |
| \`email\` | \`text\` | yes |  |  | Login address |

#### Indexes

- \`customers_pkey\`: primary key (\`id\`)
- \`customers_email_key\`: unique (\`email\`)

#### Referenced by

Only references from this schema are listed.

- \`orders_customer_fk\`: \`orders\` (\`customer_id\`) to (\`id\`), on delete cascade, on update no action

### \`orders\`

#### Columns

| Column | Type | Nullable | Default | Key | Comment |
| --- | --- | --- | --- | --- | --- |
| \`id\` | \`bigint\` | no |  | PK |  |
| \`customer_id\` | \`integer\` | no |  | FK |  |
| \`total\` | \`numeric(10,2)\` | no | \`0\` |  | Including tax |

#### Indexes

- \`orders_pkey\`: primary key (\`id\`)

#### References

- \`orders_customer_fk\`: (\`customer_id\`) to \`customers\` (\`id\`), on delete cascade, on update no action

## Views

### \`recent_orders\`

Last 30 days

\`\`\`sql
CREATE VIEW public.recent_orders AS
 SELECT id FROM public.orders;
\`\`\`

## Routines

### Function \`order_total\`

- Signature: \`order_total(o integer)\`
- Returns: \`numeric\`

Sum of an order.
`;

describe("schema markdown", () => {
  test("renders the fixture exactly", () => {
    const text = schemaMarkdown({
      target: "Local Postgres",
      overview,
      summary,
      generatedAt,
      bodies: false,
    });
    expect(text).toBe(EXPECTED);
  });

  test("escapes pipes and backticks in names and comments", () => {
    const odd: SchemaOverview = {
      db: "lab",
      schema: null,
      serverVersion: "8.4.3",
      version: "v1",
      tables: [
        {
          schema: null,
          name: "a|b",
          kind: "table",
          comment: "pipes | and `ticks`",
          columns: [
            {
              name: "x`y",
              type: "int",
              nullable: false,
              default: "'a|b'",
              comment: "one | two\nthree",
              pk: null,
            },
            { name: "`z", type: "int", nullable: true, default: null, comment: "", pk: null },
          ],
          indexes: [],
        },
      ],
      foreignKeys: [],
    };
    const text = schemaMarkdown({
      target: "My *server*",
      overview: odd,
      summary: { views: [], routines: [] },
      generatedAt,
      bodies: false,
    });
    expect(text).toContain("- Server: My \\*server\\*, version 8.4.3\n");
    expect(text).not.toContain("- Schema:");
    expect(text).toContain("### `a|b`\n");
    expect(text).toContain("  - `a|b`\n");
    expect(text).toContain("\npipes \\| and \\`ticks\\`\n");
    expect(text).toContain("| ``x`y`` | `int` | no | `'a\\|b'` |  | one \\| two three |\n");
    expect(text).toContain("| `` `z `` | `int` | yes |  |  |  |\n");
    expect(text).toContain("## Views\n\nNone.\n\n## Routines\n\nNone.\n");
  });

  test("a comment can't open a code block, strike through or decode an entity", () => {
    const table = overview.tables[0];
    if (table === undefined) throw new Error("fixture");
    for (const [comment, line] of [
      ["~~~ fenced", "\\~\\~\\~ fenced"],
      ["    indented", "indented"],
      ["~~gone~~ &lt;b&gt;", "\\~\\~gone\\~\\~ \\&lt;b\\&gt;"],
      ["  - item", "\\- item"],
      ["1. first", "1\\. first"],
    ] as const) {
      const odd = { ...overview, tables: [{ ...table, comment }] };
      const input = { target: "pg", overview: odd, summary, generatedAt, bodies: false };
      expect(schemaMarkdown(input)).toContain(`### \`customers\`\n\n${line}\n\n#### Columns`);
    }
  });

  test("code spans keep edge spaces", () => {
    const table = overview.tables[0];
    if (table === undefined) throw new Error("fixture");
    const column = {
      name: " x ",
      type: "int",
      nullable: true,
      default: " y",
      comment: "",
      pk: null,
    };
    const odd = { ...overview, tables: [{ ...table, columns: [column], indexes: [] }] };
    const input = { target: "pg", overview: odd, summary, generatedAt, bodies: false };
    expect(schemaMarkdown(input)).toContain("| `  x  ` | `int` | yes | `  y ` |  |  |\n");
  });

  test("includes routine bodies only when asked", () => {
    const body = "CREATE FUNCTION public.order_total(o integer) RETURNS numeric\n```\nAS $$ $$";
    const withBody: RoutinesSummary = {
      views: [],
      routines: [{ ...orderTotal, definition: body }],
    };
    const input = { target: "pg", overview, summary: withBody, generatedAt };
    expect(schemaMarkdown({ ...input, bodies: false })).not.toContain("CREATE FUNCTION");
    const text = schemaMarkdown({ ...input, bodies: true });
    // The fence is longer than any run of backticks in the body.
    expect(text).toContain(`\n\`\`\`\`sql\n${body}\n\`\`\`\`\n`);
    // MySQL reports the body only, and says so.
    const mysql = { ...overview, schema: null };
    const procedure: SummaryRoutine = {
      ref: { schema: null, kind: "procedure", name: "p", args: null },
      signature: "IN a int",
      returns: null,
      comment: "",
      definition: "BEGIN SELECT a; END",
    };
    const mysqlSummary: RoutinesSummary = {
      views: [{ name: "v", materialized: false, definition: "select 1 AS `x`" }],
      routines: [procedure],
    };
    const mysqlText = schemaMarkdown({
      target: "my",
      overview: mysql,
      summary: mysqlSummary,
      generatedAt,
      bodies: true,
    });
    expect(mysqlText).toContain(
      "### `v`\n\nQuery only, as the server reports it.\n\n```sql\nselect 1 AS `x`\n```\n",
    );
    expect(mysqlText).toContain(
      "### Procedure `p`\n\n- Signature: `p(IN a int)`\n\n" +
        "Body only, as the server reports it.\n\n```sql\nBEGIN SELECT a; END\n```\n",
    );
    const noBody = schemaMarkdown({
      target: "my",
      overview: mysql,
      summary: { views: [], routines: [{ ...procedure, definition: "" }] },
      generatedAt,
      bodies: true,
    });
    expect(noBody).toContain("The server didn't report a body.\n");
  });

  test("markdownFileName includes the schema only when set", () => {
    expect(markdownFileName("shop", null)).toBe("shop-schema.md");
    expect(markdownFileName("shop", "public")).toBe("shop-public-schema.md");
    expect(markdownFileName("a/b", "c:d")).toBe("a_b-c_d-schema.md");
  });
});
