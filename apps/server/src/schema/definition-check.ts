import {
  type DefinitionKind,
  type Dialect,
  M5_LIMITS,
  splitStatements,
  type Token,
  tokenize,
} from "@dpilot/shared";
import { SchemaError } from "./types.ts";

export interface CheckedDefinition {
  kind: DefinitionKind;
  /** The object's own name, as the engine stores it (PostgreSQL folds unquoted names). */
  name: string;
  /** Whether the text already says `OR REPLACE`. */
  orReplace: boolean;
  /** The statement from `CREATE` on, without a trailing semicolon. */
  body: string;
}

export interface DefinitionExpectation {
  kind: DefinitionKind;
  db: string;
  schema: string | null;
  /** Set when editing: the text must name this object. */
  same: { name: string } | null;
}

const KIND_LABELS: Record<DefinitionKind, string> = {
  view: "view",
  materialized_view: "materialized view",
  procedure: "procedure",
  function: "function",
};

function invalid(message: string): SchemaError {
  return new SchemaError("invalid_request", message);
}

const significant = (token: Token) => token.kind !== "space" && token.kind !== "comment";
const isWord = (token: Token | undefined, word: string) =>
  token?.kind === "word" && token.text.toUpperCase() === word;
const isPunct = (token: Token | undefined, text: string) =>
  token?.kind === "punct" && token.text === text;

const CLOSERS = new Set(["IF", "LOOP", "WHILE", "REPEAT", "CASE"]);

/**
 * The tokens of the one statement in `text`, or an error. Routine bodies can hold semicolons
 * (MySQL `BEGIN … END`, PostgreSQL `BEGIN ATOMIC … END`), so routines count a semicolon only
 * outside every BEGIN / CASE / IF / LOOP / WHILE / REPEAT … END nesting.
 */
function singleStatement(
  text: string,
  dialect: Dialect,
  compound: boolean,
): { source: string; tokens: Token[] } {
  if (!compound) {
    const statements = splitStatements(text, dialect);
    if (statements.length > 1) throw invalid("Write exactly one statement; this has more.");
    const only = statements[0];
    const source = only?.text ?? "";
    return { source, tokens: tokenize(source, dialect).filter(significant) };
  }
  const tokens = tokenize(text, dialect).filter(significant);
  let depth = 0;
  let end = tokens.length;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === undefined) continue;
    if (isPunct(token, ";") && depth === 0) {
      if (tokens.slice(i).some((rest) => !isPunct(rest, ";"))) {
        throw invalid("Write exactly one statement; this has more.");
      }
      end = i;
      break;
    }
    if (token.kind !== "word") continue;
    const word = token.text.toUpperCase();
    const next = tokens[i + 1];
    if (word === "END") {
      depth = Math.max(0, depth - 1);
      if (next?.kind === "word" && CLOSERS.has(next.text.toUpperCase())) i += 1;
    } else if (word === "BEGIN" || word === "CASE" || word === "LOOP" || word === "WHILE") {
      depth += 1;
    } else if (word === "REPEAT" && !isPunct(next, "(")) {
      depth += 1;
    } else if (word === "IF" && opensIf(tokens, i)) {
      depth += 1;
    }
  }
  return { source: text, tokens: tokens.slice(0, end) };
}

/** `IF` opens a block when `THEN` follows before the statement ends; `IF(a, b, c)` does not. */
function opensIf(tokens: Token[], at: number): boolean {
  for (let i = at + 1; i < tokens.length; i++) {
    const token = tokens[i];
    if (isPunct(token, ";")) return false;
    if (isWord(token, "THEN")) return true;
  }
  return false;
}

interface Header {
  kind: DefinitionKind;
  orReplace: boolean;
  /** Index of the first token after the object keyword. */
  next: number;
}

/** Skips `DEFINER = user`, whose user is `a@b`, `'a'@'b'`, `CURRENT_USER` or `CURRENT_USER()`. */
function skipDefiner(tokens: Token[], from: number): number {
  let i = from + 1;
  if (isPunct(tokens[i], "=")) i += 1;
  if (isWord(tokens[i], "CURRENT_USER")) {
    i += 1;
    return isPunct(tokens[i], "(") && isPunct(tokens[i + 1], ")") ? i + 2 : i;
  }
  i += 1;
  if (isPunct(tokens[i], "@")) i += 2;
  return i;
}

function parseHeader(tokens: Token[], dialect: Dialect, expected: DefinitionKind): Header {
  const notSupported = () =>
    invalid(
      `Write a CREATE ${KIND_LABELS[expected].toUpperCase()} statement; this isn't one the editor can apply.`,
    );
  if (!isWord(tokens[0], "CREATE")) throw notSupported();
  let i = 1;
  let orReplace = false;
  if (isWord(tokens[i], "OR") && isWord(tokens[i + 1], "REPLACE")) {
    orReplace = true;
    i += 2;
  }
  if (dialect === "mysql") {
    for (;;) {
      const token = tokens[i];
      if (isWord(token, "DEFINER")) i = skipDefiner(tokens, i);
      else if (isWord(token, "ALGORITHM")) i += isPunct(tokens[i + 1], "=") ? 3 : 2;
      else if (isWord(token, "SQL") && isWord(tokens[i + 1], "SECURITY")) i += 3;
      else break;
    }
  } else if (isWord(tokens[i], "RECURSIVE")) {
    i += 1;
  }
  const word = tokens[i]?.kind === "word" ? tokens[i]?.text.toUpperCase() : "";
  let kind: DefinitionKind;
  if (word === "VIEW") kind = "view";
  else if (word === "PROCEDURE") kind = "procedure";
  else if (word === "FUNCTION") kind = "function";
  else if (dialect === "postgres" && word === "MATERIALIZED" && isWord(tokens[i + 1], "VIEW")) {
    kind = "materialized_view";
    i += 1;
  } else throw notSupported();
  if (kind !== expected) {
    throw invalid(
      `This is a ${KIND_LABELS[kind]}, but the editor expected a ${KIND_LABELS[expected]}.`,
    );
  }
  if (kind === "materialized_view" && orReplace) {
    throw invalid("A materialized view can't use OR REPLACE; remove it.");
  }
  if (isWord(tokens[i + 1], "IF")) throw invalid("Remove IF NOT EXISTS from the definition.");
  return { kind, orReplace, next: i + 1 };
}

function identifierText(token: Token | undefined, dialect: Dialect): string | null {
  if (token === undefined) return null;
  if (token.kind === "ident") {
    const quote = token.text.charAt(0);
    return token.text.slice(1, -1).replaceAll(quote + quote, quote);
  }
  if (token.kind !== "word") return null;
  return dialect === "postgres" ? token.text.toLowerCase() : token.text;
}

/** The dotted name at `from`: its parts, as the engine reads them. */
function parseName(tokens: Token[], from: number, dialect: Dialect): string[] {
  const parts: string[] = [];
  let i = from;
  for (;;) {
    const part = identifierText(tokens[i], dialect);
    if (part === null) throw invalid("The definition needs a name after the object type.");
    parts.push(part);
    if (!isPunct(tokens[i + 1], ".")) return parts;
    i += 2;
  }
}

function checkPlace(parts: string[], dialect: Dialect, expect: DefinitionExpectation): string {
  const unit = dialect === "mysql" ? "database" : "schema";
  const open = dialect === "mysql" ? expect.db : (expect.schema ?? "public");
  const name = parts[parts.length - 1] ?? "";
  if (parts.length > 2) throw invalid("The name can have at most one qualifier.");
  if (parts.length === 1) {
    if (dialect === "postgres") {
      throw invalid(
        `Qualify the name as \`${open}.${name}\`, so it lands in the ${unit} you have open.`,
      );
    }
    return name;
  }
  if (parts[0] !== open) {
    throw invalid(
      `The name is in the ${unit} "${parts[0]}", but the ${unit} open here is "${open}". Open that ${unit} to create it there.`,
    );
  }
  return name;
}

const sameName = (dialect: Dialect, a: string, b: string) =>
  dialect === "mysql" ? a.toLowerCase() === b.toLowerCase() : a === b;

/** Checks that `text` is one CREATE statement of the expected kind and place. */
export function checkDefinition(
  text: string,
  dialect: Dialect,
  expect: DefinitionExpectation,
): CheckedDefinition {
  if (new TextEncoder().encode(text).length > M5_LIMITS.definitionBytes) {
    throw invalid("The definition is over 1 MB.");
  }
  const routine = expect.kind === "procedure" || expect.kind === "function";
  const { source, tokens } = singleStatement(text, dialect, routine);
  const first = tokens[0];
  const last = tokens[tokens.length - 1];
  if (first === undefined || last === undefined) throw invalid("Write the definition first.");
  const header = parseHeader(tokens, dialect, expect.kind);
  const name = checkPlace(parseName(tokens, header.next, dialect), dialect, expect);
  if (expect.same !== null && !sameName(dialect, name, expect.same.name)) {
    throw invalid(
      `The definition names ${name}, but this is ${expect.same.name}. Create it as new, then drop the old one.`,
    );
  }
  return {
    kind: header.kind,
    name,
    orReplace: header.orReplace,
    body: source.slice(first.start, last.end),
  };
}
