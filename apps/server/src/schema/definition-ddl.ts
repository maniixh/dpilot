import {
  type DefinitionKind,
  type DefinitionOpRequest,
  type Dialect,
  tokenize,
} from "@dpilot/shared";
import { quoteIdent } from "../engines/dialect.ts";
import type { CheckedDefinition } from "./definition-check.ts";
import { SchemaError } from "./types.ts";

export interface DefinitionInput {
  checked: CheckedDefinition | null;
  kind: DefinitionKind;
  schema: string | null;
  name: string;
  /** PostgreSQL routines: the identity arguments, e.g. `integer, text`. */
  args: string | null;
}

export interface DefinitionStatements {
  statements: string[];
  destructive: boolean;
  destructiveReasons: string[];
  warnings: string[];
  atomic: boolean;
}

const KEYWORDS: Record<DefinitionKind, string> = {
  view: "VIEW",
  materialized_view: "MATERIALIZED VIEW",
  procedure: "PROCEDURE",
  function: "FUNCTION",
};

const LABELS: Record<DefinitionKind, string> = {
  view: "view",
  materialized_view: "materialized view",
  procedure: "procedure",
  function: "function",
};

function invalid(message: string): SchemaError {
  return new SchemaError("invalid_request", message);
}

function target(dialect: Dialect, input: DefinitionInput): string {
  const name = quoteIdent(dialect, input.name);
  return input.schema === null ? name : `${quoteIdent(dialect, input.schema)}.${name}`;
}

/** Identity arguments go in as written, so they must stay inside the parentheses. */
function checkedArgs(args: string): string {
  let depth = 0;
  for (const token of tokenize(args, "postgres")) {
    if (token.kind === "comment") throw invalid("The argument list can't hold comments.");
    if (token.kind !== "punct") continue;
    if (token.text === ";") throw invalid("The argument list can't hold a semicolon.");
    if (token.text === "(") depth += 1;
    if (token.text === ")") depth -= 1;
    if (depth < 0) throw invalid("The argument list has an unmatched parenthesis.");
  }
  if (depth !== 0) throw invalid("The argument list has an unmatched parenthesis.");
  return args.trim();
}

function dropStatement(dialect: Dialect, input: DefinitionInput): string {
  const routine = input.kind === "procedure" || input.kind === "function";
  const signature =
    dialect === "postgres" && routine && input.args !== null ? `(${checkedArgs(input.args)})` : "";
  return `DROP ${KEYWORDS[input.kind]} ${target(dialect, input)}${signature}`;
}

function requireChecked(input: DefinitionInput): CheckedDefinition {
  if (input.checked === null) throw invalid("Write the definition first.");
  return input.checked;
}

/** `CREATE` with `OR REPLACE` after it, unless the text already has it. */
function withOrReplace(checked: CheckedDefinition): string {
  if (checked.orReplace) return checked.body;
  const create = "CREATE".length;
  return `${checked.body.slice(0, create)} OR REPLACE${checked.body.slice(create)}`;
}

const plain = (statements: string[]): DefinitionStatements => ({
  statements,
  destructive: false,
  destructiveReasons: [],
  warnings: [],
  atomic: false,
});

function replace(dialect: Dialect, input: DefinitionInput): DefinitionStatements {
  const checked = requireChecked(input);
  const label = LABELS[input.kind];
  if (input.kind === "view") return plain([withOrReplace(checked)]);
  if (input.kind === "materialized_view") {
    return {
      statements: [dropStatement(dialect, input), checked.body],
      destructive: true,
      destructiveReasons: [
        "Drops the materialized view first; its indexes must be recreated and its data is re-materialised.",
      ],
      warnings: [],
      atomic: true,
    };
  }
  if (dialect === "postgres") return plain([withOrReplace(checked)]);
  return {
    statements: [dropStatement(dialect, { ...input, args: null }), checked.body],
    destructive: true,
    destructiveReasons: [
      `Drops the ${label} first; grants on it are lost.`,
      `If the create fails, the ${label} stays dropped.`,
    ],
    warnings: [],
    atomic: false,
  };
}

/** The statements that create, replace or drop one view or routine. */
export function buildDefinitionStatements(
  op: DefinitionOpRequest["op"],
  dialect: Dialect,
  input: DefinitionInput,
): DefinitionStatements {
  if (op === "create") return plain([requireChecked(input).body]);
  if (op === "replace") return replace(dialect, input);
  return {
    statements: [dropStatement(dialect, input)],
    destructive: true,
    destructiveReasons: [`Dropping the ${LABELS[input.kind]} removes it.`],
    warnings: [],
    atomic: false,
  };
}
