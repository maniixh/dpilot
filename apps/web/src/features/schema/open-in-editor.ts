import { useCallback } from "react";
import { useLocation } from "wouter";
import { editorHref } from "../explorer/paths.ts";
import { openSqlTab } from "../sql/tabs-model.ts";
import { scriptOf } from "./ops-model.ts";

/** Returns the reason it couldn't open, or null once the editor is on its way. */
export type OpenInEditor = (statements: readonly string[]) => string | null;

const NO_TAB = "Dpilot couldn't open a new SQL editor tab. Close one first, or free some storage.";

/** Opens the statements in a new SQL editor tab (the M3 tab list in local storage). */
export function useOpenInEditor(target: string, db: string | null): OpenInEditor {
  const [, navigate] = useLocation();
  return useCallback(
    (statements) => {
      if (!openSqlTab(localStorage, target, db, scriptOf(statements))) return NO_TAB;
      navigate(editorHref(target, db));
      return null;
    },
    [target, db, navigate],
  );
}
