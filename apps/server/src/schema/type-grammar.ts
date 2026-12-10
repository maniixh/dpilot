import type { Dialect } from "@dpilot/shared";

export type ParsedType = { ok: true; canonical: string } | { ok: false; message: string };

const MYSQL_NUMERIC = [
  "tinyint",
  "smallint",
  "mediumint",
  "int",
  "integer",
  "bigint",
  "decimal",
  "dec",
  "numeric",
  "fixed",
  "float",
  "double",
  "double precision",
  "real",
] as const;

const MYSQL_OTHER = [
  "bit",
  "bool",
  "boolean",
  "char",
  "varchar",
  "binary",
  "varbinary",
  "tinytext",
  "mediumtext",
  "longtext",
  "text",
  "tinyblob",
  "mediumblob",
  "longblob",
  "blob",
  "enum",
  "set",
  "date",
  "datetime",
  "timestamp",
  "time",
  "year",
  "json",
  "geometry",
  "point",
  "linestring",
  "polygon",
  "multipoint",
  "multilinestring",
  "multipolygon",
  "geometrycollection",
] as const;

const POSTGRES_TYPES = [
  "smallint",
  "integer",
  "int",
  "bigint",
  "int2",
  "int4",
  "int8",
  "smallserial",
  "serial",
  "bigserial",
  "serial2",
  "serial4",
  "serial8",
  "numeric",
  "decimal",
  "real",
  "double precision",
  "float",
  "float4",
  "float8",
  "money",
  "boolean",
  "bool",
  "char",
  "character",
  "varchar",
  "character varying",
  "text",
  "bpchar",
  "bytea",
  "date",
  "time",
  "timestamp",
  "timestamptz",
  "timetz",
  "interval",
  "uuid",
  "json",
  "jsonb",
  "jsonpath",
  "xml",
  "inet",
  "cidr",
  "macaddr",
  "macaddr8",
  "point",
  "line",
  "lseg",
  "box",
  "path",
  "polygon",
  "circle",
  "tsvector",
  "tsquery",
  "bit",
  "varbit",
  "bit varying",
  "int4range",
  "int8range",
  "numrange",
  "tsrange",
  "tstzrange",
  "daterange",
  "int4multirange",
  "int8multirange",
  "nummultirange",
  "tsmultirange",
  "tstzmultirange",
  "datemultirange",
  "oid",
] as const;

export const TYPE_NAMES: Record<Dialect, readonly string[]> = {
  mysql: [...MYSQL_NUMERIC, ...MYSQL_OTHER],
  postgres: POSTGRES_TYPES,
};

const MYSQL_NUMERIC_SET: ReadonlySet<string> = new Set(MYSQL_NUMERIC);
const TIME_ZONE_TYPES: ReadonlySet<string> = new Set(["time", "timestamp"]);
const MYSQL_LIST_TYPES: ReadonlySet<string> = new Set(["enum", "set"]);
const MAX_WORDS_IN_NAME = 2;
const MAX_ARGS = 2;

/** Quoted-value lists exist only on MySQL; a Postgres user type may share the name. */
function isListType(dialect: Dialect, name: string): boolean {
  return dialect === "mysql" && MYSQL_LIST_TYPES.has(name);
}

type Token =
  | { kind: "word"; text: string }
  | { kind: "number"; text: string }
  | { kind: "string"; text: string }
  | { kind: "punct"; text: "(" | ")" | "," | "[]" };

function readString(text: string, start: number): { value: string; end: number } | null {
  let value = "";
  let i = start + 1;
  while (i < text.length) {
    const char = text.charAt(i);
    if (char !== "'") {
      value += char;
      i++;
    } else if (text.charAt(i + 1) === "'") {
      value += "'";
      i += 2;
    } else {
      return { value, end: i + 1 };
    }
  }
  return null;
}

function tokenizeType(text: string): Token[] | string {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const char = text.charAt(i);
    const rest = text.slice(i);
    const number = /^\d{1,5}(?![\w$])/.exec(rest);
    const word = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(rest);
    if (/\s/.test(char)) {
      i++;
    } else if (char === "(" || char === ")" || char === ",") {
      tokens.push({ kind: "punct", text: char });
      i++;
    } else if (rest.startsWith("[]")) {
      tokens.push({ kind: "punct", text: "[]" });
      i += 2;
    } else if (number) {
      tokens.push({ kind: "number", text: number[0] });
      i += number[0].length;
    } else if (word) {
      tokens.push({ kind: "word", text: word[0] });
      i += word[0].length;
    } else if (char === "'") {
      const parsed = readString(text, i);
      if (!parsed) return "Unterminated string in type";
      tokens.push({ kind: "string", text: parsed.value });
      i = parsed.end;
    } else {
      return `Unexpected "${char}" in type`;
    }
  }
  return tokens;
}

class Cursor {
  position = 0;
  constructor(readonly tokens: readonly Token[]) {}

  peek(offset = 0): Token | undefined {
    return this.tokens[this.position + offset];
  }

  done(): boolean {
    return this.position >= this.tokens.length;
  }

  isPunct(text: string, offset = 0): boolean {
    const token = this.peek(offset);
    return token?.kind === "punct" && token.text === text;
  }

  word(offset = 0): string | null {
    const token = this.peek(offset);
    return token?.kind === "word" ? token.text.toLowerCase() : null;
  }
}

function matchName(
  dialect: Dialect,
  cursor: Cursor,
  userTypes: ReadonlySet<string>,
): string | null {
  const known: ReadonlySet<string> = new Set(TYPE_NAMES[dialect]);
  for (let count = MAX_WORDS_IN_NAME; count >= 1; count--) {
    const words: string[] = [];
    for (let offset = 0; offset < count; offset++) {
      const token = cursor.peek(offset);
      if (token?.kind !== "word") break;
      words.push(token.text);
    }
    if (words.length !== count) continue;
    const lowered = words.join(" ").toLowerCase();
    const first = words[0] ?? "";
    if (known.has(lowered)) {
      cursor.position += count;
      return lowered;
    }
    if (count === 1 && dialect === "postgres" && userTypes.has(first)) {
      cursor.position += 1;
      return first;
    }
  }
  return null;
}

function parseArgs(dialect: Dialect, cursor: Cursor, name: string): string[] | string {
  const list = isListType(dialect, name);
  const args: string[] = [];
  cursor.position++;
  for (;;) {
    const token = cursor.peek();
    if (!token) return "Unterminated type arguments";
    if (list) {
      if (token.kind !== "string") return `${name} needs quoted values`;
      args.push(`'${token.text.replaceAll("'", "''")}'`);
    } else {
      if (token.kind !== "number") return "Type arguments must be integers";
      args.push(token.text);
    }
    cursor.position++;
    if (cursor.isPunct(")")) {
      cursor.position++;
      break;
    }
    if (!cursor.isPunct(",")) return "Invalid type arguments";
    cursor.position++;
  }
  if (!list && args.length > MAX_ARGS) return "Too many type arguments";
  return args;
}

function parseTimeZone(cursor: Cursor, name: string, word: string): string | null {
  const valid = TIME_ZONE_TYPES.has(name) && cursor.word(1) === "time" && cursor.word(2) === "zone";
  if (!valid) return null;
  cursor.position += 3;
  return `${word} time zone`;
}

function parseModifiers(dialect: Dialect, cursor: Cursor, name: string): string[] | string {
  const modifiers: string[] = [];
  while (!cursor.done()) {
    const word = cursor.word();
    if (dialect === "postgres" && cursor.isPunct("[]")) {
      modifiers.push("[]");
      cursor.position++;
    } else if (dialect === "mysql" && (word === "unsigned" || word === "zerofill")) {
      if (!MYSQL_NUMERIC_SET.has(name)) return `${word} only applies to numeric types`;
      modifiers.push(word);
      cursor.position++;
    } else if (dialect === "mysql" && word === "character" && cursor.word(1) === "set") {
      const charset = cursor.peek(2);
      if (charset?.kind !== "word") return "CHARACTER SET needs a name";
      modifiers.push(`character set ${charset.text.toLowerCase()}`);
      cursor.position += 3;
    } else if (dialect === "postgres" && (word === "with" || word === "without")) {
      const modifier = parseTimeZone(cursor, name, word);
      if (modifier === null) return `Invalid modifier "${word}"`;
      modifiers.push(modifier);
    } else {
      return "Unsupported type modifier";
    }
  }
  return modifiers;
}

/** Accepts only `name [(args)] [allowlisted modifiers]` and returns it in canonical form. */
export function parseType(
  dialect: Dialect,
  text: string,
  userTypes: ReadonlySet<string>,
): ParsedType {
  const tokens = tokenizeType(text);
  if (typeof tokens === "string") return { ok: false, message: tokens };
  const cursor = new Cursor(tokens);
  const name = matchName(dialect, cursor, userTypes);
  if (name === null) return { ok: false, message: "Unknown type" };

  let args: string[] = [];
  if (cursor.isPunct("(")) {
    const parsed = parseArgs(dialect, cursor, name);
    if (typeof parsed === "string") return { ok: false, message: parsed };
    args = parsed;
  } else if (isListType(dialect, name)) {
    return { ok: false, message: `${name} needs quoted values` };
  }

  const modifiers = parseModifiers(dialect, cursor, name);
  if (typeof modifiers === "string") return { ok: false, message: modifiers };

  const head = args.length > 0 ? `${name}(${args.join(",")})` : name;
  const spaced = modifiers.filter((modifier) => modifier !== "[]");
  const arrays = modifiers.filter((modifier) => modifier === "[]").join("");
  return { ok: true, canonical: [head, ...spaced].join(" ") + arrays };
}
