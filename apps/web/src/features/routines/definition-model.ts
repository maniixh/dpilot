import type { DefinitionKind, DefinitionOpRequest } from "@dpilot/shared";
import { databaseHref, type ExplorerPath } from "../explorer/paths.ts";

export const DEFINITION_LABELS: Record<DefinitionKind, string> = {
  view: "view",
  materialized_view: "materialized view",
  procedure: "procedure",
  function: "function",
};

/** An existing view or routine, as the editor, screens and menus name it. */
export interface DefinitionObject {
  target: string;
  db: string;
  schema: string | null;
  kind: DefinitionKind;
  name: string;
  /** PostgreSQL identity arguments; null on MySQL, for views, or for "the only one". */
  args: string | null;
}

/** "with_tax(integer)" for a PostgreSQL routine, else the bare name. */
export function objectLabel(object: DefinitionObject): string {
  return object.args === null ? object.name : `${object.name}(${object.args})`;
}

type DefinitionOp =
  | { op: "create"; kind: DefinitionKind; schema: string | null; text: string }
  | { op: "replace"; object: DefinitionObject; text: string; version: string }
  | { op: "drop"; object: DefinitionObject; version: string | null };

/** The request for preview and apply; apply sets `confirmed` once a destructive one is accepted. */
export function definitionRequest(input: DefinitionOp): DefinitionOpRequest {
  if (input.op === "create") {
    const { kind, schema, text } = input;
    return {
      op: "create",
      kind,
      schema,
      name: null,
      args: null,
      text,
      version: null,
      confirmed: false,
    };
  }
  const { kind, schema, name, args } = input.object;
  const text = input.op === "replace" ? input.text : null;
  return { op: input.op, kind, schema, name, args, text, version: input.version, confirmed: false };
}

/** An object's definition as the editor loaded it: the text and the version it belongs to. */
export interface LoadedDefinition {
  text: string;
  version: string;
  /** The replace request for edited text, always carrying the version loaded with `text`. */
  request: (edited: string) => DefinitionOpRequest;
}

/**
 * Freezes the text and version together. The screen's query refetches in the background (on
 * focus, after other changes), and sending a newer version with older text would overwrite a
 * change made elsewhere instead of failing as stale.
 */
export function loadDefinition(
  object: DefinitionObject,
  text: string,
  version: string,
): LoadedDefinition {
  return {
    text,
    version,
    request: (edited) => definitionRequest({ op: "replace", object, text: edited, version }),
  };
}

/**
 * Null args mean "the only one", so they match any overload of the name. A PostgreSQL path
 * without a schema is in the default one, so it matches any schema the same way.
 */
const matches = (a: string | null, b: string | null) => a === null || b === null || a === b;

function isObjectPath(path: ExplorerPath, object: DefinitionObject): boolean {
  if (path.kind === "target" || path.kind === "editor") return false;
  if (path.target !== object.target || path.db !== object.db) return false;
  const isView = object.kind === "view" || object.kind === "materialized_view";
  switch (path.kind) {
    case "view":
      return isView && matches(path.schema, object.schema) && path.name === object.name;
    case "routine": {
      const { ref } = path;
      return (
        ref.kind === object.kind &&
        matches(ref.schema, object.schema) &&
        ref.name === object.name &&
        matches(ref.args, object.args)
      );
    }
    case "definition-edit":
      return (
        path.definitionKind === object.kind &&
        matches(path.schema, object.schema) &&
        path.name === object.name &&
        matches(path.args, object.args)
      );
    default:
      return false;
  }
}

/** Where to go once the object is dropped: off its own screens, to the database page. */
export function dropRedirect(path: ExplorerPath | null, object: DefinitionObject): string | null {
  if (path === null || !isObjectPath(path, object)) return null;
  return databaseHref(object.target, object.db);
}
