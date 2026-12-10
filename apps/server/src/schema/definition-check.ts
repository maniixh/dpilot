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
  /**
   * MySQL only: whether the server reads a backslash in a quoted string as an escape (false under
   * NO_BACKSLASH_ESCAPES). Ignored on PostgreSQL.
   */
  backslashEscapes: boolean;
  /**
   * PostgreSQL only: whether plain '...' strings keep backslashes literally (false when
   * standard_conforming_strings is off). Ignored on MySQL.
   */
  standardStrings: boolean;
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
  const end = dialect === "mysql" ? mysqlStatementEnd(tokens) : postgresStatementEnd(tokens);
  return { source: text, tokens: tokens.slice(0, end) };
}

function tooMany(): SchemaError {
  return invalid("Write exactly one statement; this has more.");
}

/** A depth-0 semicolon may only be followed by more semicolons. */
function endAt(tokens: Token[], at: number): number {
  if (tokens.slice(at).some((rest) => !isPunct(rest, ";"))) throw tooMany();
  return at;
}

/**
 * PostgreSQL has one block outside a dollar-quoted body: the SQL-standard `BEGIN ATOMIC … END`
 * of a function or procedure. It opens only at the top level and outside parentheses (where a
 * parameter could be named `begin`); inside it only `CASE … END` pairs nest, because a
 * SQL-language body has no other blocks. A name spelled `begin atomic` inside the body is
 * therefore just a name. Anything left open at the end is refused.
 */
const isAtomic = (tokens: Token[], at: number) => isWord(tokens[at + 1], "ATOMIC");

function postgresStatementEnd(tokens: Token[]): number {
  let depth = 0;
  let parens = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === undefined) continue;
    if (isPunct(token, "(")) parens += 1;
    else if (isPunct(token, ")")) parens = Math.max(0, parens - 1);
    else if (isPunct(token, ";") && depth === 0) return endAt(tokens, i);
    else if (depth === 0 && parens === 0 && isWord(token, "BEGIN") && isAtomic(tokens, i)) {
      depth = 1;
      i += 1;
    } else if (depth > 0 && isWord(token, "CASE")) depth += 1;
    else if (depth > 0 && isWord(token, "END")) depth -= 1;
  }
  if (depth !== 0) throw unbalanced();
  return tokens.length;
}

const CHARACTERISTIC_STARTS = new Set(["LANGUAGE", "NOT", "DETERMINISTIC", "CONTAINS", "NO"]);
const TYPE_WORDS = new Set(["UNSIGNED", "SIGNED", "ZEROFILL", "VARYING", "PRECISION", "BINARY"]);

function skipParens(tokens: Token[], from: number): number {
  let depth = 0;
  for (let i = from; i < tokens.length; i++) {
    if (isPunct(tokens[i], "(")) depth += 1;
    else if (isPunct(tokens[i], ")") && --depth === 0) return i + 1;
  }
  return tokens.length;
}

/** After `RETURNS`: the type, with its length and character set clauses. */
function skipReturnsType(tokens: Token[], from: number): number {
  let i = from + 1;
  if (isPunct(tokens[i], "(")) i = skipParens(tokens, i);
  for (;;) {
    const current = tokens[i];
    const word = current?.kind === "word" ? current.text.toUpperCase() : "";
    if (TYPE_WORDS.has(word)) i += 1;
    else if (word === "CHARSET" || word === "COLLATE") i += 2;
    else if (word === "CHARACTER" && isWord(tokens[i + 1], "SET")) i += 3;
    else return i;
  }
}

/**
 * Index of the first token of a MySQL routine's body: after the parameter list and the
 * characteristics (`RETURNS`, `LANGUAGE`, `[NOT] DETERMINISTIC`, data access, `SQL SECURITY`,
 * `COMMENT`). If the header is not recognised, nothing counts as the start, so a compound
 * body is refused rather than guessed at.
 */
function mysqlBodyStart(tokens: Token[]): number {
  const open = tokens.findIndex((token) => isPunct(token, "("));
  if (open < 0) return -1;
  let i = skipParens(tokens, open);
  for (;;) {
    const token = tokens[i];
    const word = token?.kind === "word" ? token.text.toUpperCase() : "";
    if (word === "RETURNS") i = skipReturnsType(tokens, i + 1);
    else if (word === "NOT" || word === "DETERMINISTIC") i += 1;
    else if (CHARACTERISTIC_STARTS.has(word)) i += 2;
    else if (word === "READS" || word === "MODIFIES") i += 3;
    else if (word === "SQL" && isWord(tokens[i + 1], "SECURITY")) i += 3;
    else if (word === "COMMENT") i += 2;
    else return i;
  }
}

type Construct = "begin" | "if" | "case-stmt" | "case-expr" | "loop" | "repeat" | "while";

const LOOP_WORDS: Record<string, Construct> = {
  IF: "if",
  LOOP: "loop",
  WHILE: "while",
  REPEAT: "repeat",
  CASE: "case-stmt",
};

function unbalanced(): SchemaError {
  return invalid("The definition's BEGIN, IF, CASE or loop blocks don't line up with their END.");
}

/**
 * The index after the condition list of `DECLARE [CONTINUE|EXIT|UNDO] HANDLER FOR cond[, cond…]`
 * starting at a DECLARE token, or -1 when `at` is some other declaration. A condition is
 * `SQLSTATE [VALUE] 'xxxxx'`, a number, SQLWARNING, SQLEXCEPTION, `NOT FOUND` or a name.
 */
function handlerEnd(tokens: Token[], at: number): number {
  const kind = tokens[at + 1];
  const known = isWord(kind, "CONTINUE") || isWord(kind, "EXIT") || isWord(kind, "UNDO");
  if (!known || !isWord(tokens[at + 2], "HANDLER") || !isWord(tokens[at + 3], "FOR")) return -1;
  let i = at + 4;
  for (;;) {
    const token = tokens[i];
    if (isWord(token, "SQLSTATE")) i += isWord(tokens[i + 1], "VALUE") ? 3 : 2;
    else if (isWord(token, "NOT") && isWord(tokens[i + 1], "FOUND")) i += 2;
    else if (token?.kind === "word" || token?.kind === "ident" || token?.kind === "number") i += 1;
    else throw unbalanced();
    if (!isPunct(tokens[i], ",")) return i;
    i += 1;
  }
}

/**
 * MySQL blocks, tracked as a stack of open constructs. Only a reserved word or a position can
 * tell a block from a name (`begin` is not reserved), so a block opens only in statement
 * position: the routine body's first token (a `label:` may precede it), after `;` inside a
 * block, after BEGIN, LOOP, REPEAT, the DO of a WHILE, the THEN or ELSE of an IF or CASE
 * statement (never of a CASE expression), and after the condition list of a DECLARE … HANDLER.
 * A CASE anywhere else is an expression. Each END must match the construct on top of the stack;
 * a mismatch, a stray END, or anything left open at the end is refused, so the scan fails
 * closed. A `;` with nothing open ends the statement and may only be followed by more `;`.
 */
function mysqlStatementEnd(tokens: Token[]): number {
  const bodyStart = mysqlBodyStart(tokens);
  const stack: Construct[] = [];
  let pos = false;
  let doPending = false;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === undefined) continue;
    const top = stack[stack.length - 1];
    if (i === bodyStart) pos = true;
    if (isPunct(token, ";")) {
      if (top === undefined) return endAt(tokens, i);
      if (top === "case-expr") throw unbalanced();
      pos = true;
      continue;
    }
    if (token.kind !== "word" && token.kind !== "ident") {
      pos = false;
      continue;
    }
    if (pos && isPunct(tokens[i + 1], ":") && !isPunct(tokens[i + 2], "=")) {
      i += 1;
      continue;
    }
    const word = token.kind === "word" ? token.text.toUpperCase() : "";
    const wasPos = pos;
    pos = false;
    if (wasPos && word === "BEGIN") {
      stack.push("begin");
      pos = true;
    } else if (wasPos && (word === "LOOP" || word === "REPEAT")) {
      stack.push(LOOP_WORDS[word] ?? "loop");
      pos = true;
    } else if (wasPos && word === "WHILE") {
      stack.push("while");
      doPending = true;
    } else if (wasPos && (word === "IF" || word === "CASE")) {
      stack.push(LOOP_WORDS[word] ?? "if");
    } else if (word === "CASE") {
      stack.push("case-expr");
    } else if (word === "DO" && top === "while" && doPending) {
      doPending = false;
      pos = true;
    } else if ((word === "THEN" || word === "ELSE") && (top === "if" || top === "case-stmt")) {
      pos = true;
    } else if (wasPos && word === "DECLARE") {
      const end = handlerEnd(tokens, i);
      if (end >= 0) {
        i = end - 1;
        pos = true;
      }
    } else if (word === "END") {
      const next = tokens[i + 1];
      const closes = next?.kind === "word" ? next.text.toUpperCase() : "";
      const expected: Construct | undefined =
        closes in LOOP_WORDS ? LOOP_WORDS[closes] : top === "case-expr" ? "case-expr" : "begin";
      if (top === undefined || top !== expected) throw unbalanced();
      stack.pop();
      if (closes in LOOP_WORDS) i += 1;
    }
  }
  if (stack.length > 0) throw unbalanced();
  return tokens.length;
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

/**
 * MySQL routine names are case-insensitive. View names follow the table rules, which depend on
 * `lower_case_table_names`, so they are compared exactly: with it at 0, `orders` and `Orders`
 * are two views.
 */
const sameName = (dialect: Dialect, kind: DefinitionKind, a: string, b: string) =>
  dialect === "mysql" && (kind === "procedure" || kind === "function")
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;

/**
 * MySQL runs the content of an executable comment (slash-star-bang) only when the server
 * version allows it, and never runs the MariaDB-only form, so the scanner can't know which text
 * is code. The shared tokenizer reads them all as code, so a definition that has one is refused.
 * The tokenizer reports each marker as a space token that starts a block comment, which a string
 * or quoted name never produces.
 */
function refuseExecutableComments(text: string): void {
  for (const token of tokenize(text, "mysql")) {
    if (token.kind === "space" && token.text.startsWith("/*")) {
      throw invalid("Remove executable comments (/*! … */) from the definition.");
    }
  }
}

/**
 * The shared tokenizer always reads a MySQL backslash as an escape inside '...' and "...", but the
 * server reads it literally under NO_BACKSLASH_ESCAPES, and in a "..." name under ANSI_QUOTES. A
 * quoted token with a backslash could then end somewhere else for the server, so such text is
 * refused: '...' when the server has escapes off, "..." always.
 */
function refuseLiteralBackslashes(text: string, backslashEscapes: boolean): void {
  for (const token of tokenize(text, "mysql")) {
    if (token.kind !== "string" || !token.text.includes("\\")) continue;
    if (token.text.startsWith('"')) {
      throw invalid(
        "Remove backslashes from double-quoted text; the server may read it as a name, where backslashes are literal. Use single quotes for strings.",
      );
    }
    if (!backslashEscapes) {
      throw invalid(
        "This server treats backslashes in strings literally (NO_BACKSLASH_ESCAPES); remove backslashes from quoted text.",
      );
    }
  }
}

/**
 * The shared tokenizer reads a plain PostgreSQL '...' string with no backslash escapes, but a
 * server with standard_conforming_strings off reads them as escapes, so such a string could end
 * somewhere else for the server. Plain strings with a backslash are refused there; E'...' is read
 * with escapes by both, and dollar quotes have none.
 */
function refuseEscapingBackslashes(text: string): void {
  for (const token of tokenize(text, "postgres")) {
    if (token.kind === "string" && token.text.startsWith("'") && token.text.includes("\\")) {
      throw invalid(
        "This server reads backslashes in strings as escapes (standard_conforming_strings is off); remove backslashes from quoted text or use E'…'.",
      );
    }
  }
}

/**
 * PostgreSQL joins string constants separated only by whitespace with a newline (comments
 * allowed), and a continued segment of an E'...' string keeps E's backslash escapes. The shared
 * tokenizer reads the continued segment as a plain string, so it could end somewhere else for the
 * server. A string that follows an E-string with only space and comments between, including a
 * newline, is refused.
 */
function refuseContinuedEStrings(text: string): void {
  let afterEString = false;
  let newline = false;
  for (const token of tokenize(text, "postgres")) {
    if (token.kind === "space" || token.kind === "comment") {
      if (token.text.includes("\n")) newline = true;
      continue;
    }
    if (afterEString && newline && token.kind === "string" && token.text.startsWith("'")) {
      throw invalid("Put an E-string on one line; continued E-strings aren't supported.");
    }
    afterEString = token.kind === "string" && /^[eE]'/.test(token.text);
    newline = false;
  }
}

/**
 * The server-side single-statement check prepares the text with one bound parameter, so text
 * that holds a placeholder of its own (`?` on MySQL, `$1` on PostgreSQL) could bind it and run.
 * A placeholder outside strings, comments and quoted names is refused. The tokenizer reads a
 * dollar quote (`$$`, `$tag$`) as a string, so only `$<digits>` counts on PostgreSQL.
 */
function refusePlaceholders(text: string, dialect: Dialect): void {
  for (const token of tokenize(text, dialect)) {
    const placeholder =
      dialect === "mysql"
        ? token.kind === "punct" && token.text === "?"
        : token.kind === "number" && /^\$\d+$/.test(token.text);
    if (placeholder) throw invalid("Remove parameter placeholders (? or $1) from the definition.");
  }
}

/** Checks that `text` is one CREATE statement of the expected kind and place. */
export function checkDefinition(
  text: string,
  dialect: Dialect,
  expect: DefinitionExpectation,
): CheckedDefinition {
  if (new TextEncoder().encode(text).length > M5_LIMITS.definitionBytes) {
    throw invalid("The definition is over 1 MB.");
  }
  if (dialect === "mysql") {
    refuseExecutableComments(text);
    refuseLiteralBackslashes(text, expect.backslashEscapes);
  } else {
    refuseContinuedEStrings(text);
    if (!expect.standardStrings) refuseEscapingBackslashes(text);
  }
  refusePlaceholders(text, dialect);
  const routine = expect.kind === "procedure" || expect.kind === "function";
  const { source, tokens } = singleStatement(text, dialect, routine);
  const first = tokens[0];
  const last = tokens[tokens.length - 1];
  if (first === undefined || last === undefined) throw invalid("Write the definition first.");
  const header = parseHeader(tokens, dialect, expect.kind);
  const name = checkPlace(parseName(tokens, header.next, dialect), dialect, expect);
  if (expect.same !== null && !sameName(dialect, expect.kind, name, expect.same.name)) {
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
