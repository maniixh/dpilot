export type LiteralMode =
  | { dialect: "mysql"; backslashEscapes: boolean }
  | { dialect: "postgres"; standardStrings: boolean };

/** Quotes text as a SQL string literal for the connection's current escaping mode. */
export function quoteLiteral(mode: LiteralMode, text: string): string {
  const doubled = text.replaceAll("'", "''");
  if (mode.dialect === "mysql") {
    if (!mode.backslashEscapes) return `'${doubled}'`;
    return `'${doubled.replaceAll("\\", "\\\\").replaceAll("\0", "\\0")}'`;
  }
  if (mode.standardStrings) return `'${doubled}'`;
  return `E'${doubled.replaceAll("\\", "\\\\")}'`;
}

export function hexLiteral(dialect: "mysql" | "postgres", bytes: Uint8Array): string {
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return dialect === "mysql" ? `X'${hex}'` : `'\\x${hex}'::bytea`;
}
