import type { SchemaOverview, TableDesign, TriggerDesign } from "@dpilot/shared";

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The auto-increment counter moves with every insert, so it isn't part of the design. */
export function designVersion(design: Omit<TableDesign, "version" | "triggers">): Promise<string> {
  const stable = { ...design, options: { ...design.options, autoIncrement: null } };
  return sha256Hex(canonicalJson(stable));
}

export function triggerVersion(trigger: Omit<TriggerDesign, "version">): Promise<string> {
  return sha256Hex(canonicalJson(trigger));
}

/** A view's or routine's version: its definition text and signature. */
export function definitionVersion(parts: {
  kind: string;
  name: string;
  args: string | null;
  definition: string | null;
  signature: string;
}): Promise<string> {
  return sha256Hex(canonicalJson(parts));
}

/** An overview's version: everything it reports, so any catalog change shows on refetch. */
export function overviewVersion(overview: Omit<SchemaOverview, "version">): Promise<string> {
  return sha256Hex(canonicalJson(overview));
}
