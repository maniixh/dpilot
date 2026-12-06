import { VIEW_TABS, type ViewTab } from "../explorer/paths.ts";

/**
 * The view screen's tabs and the one to show. `hasDependencies` is null until the view's
 * details load: the requested tab is kept meanwhile, so a link to Dependencies or Columns
 * shows a loading line rather than briefly falling back to the Data grid.
 */
export function viewTabs(
  requested: ViewTab,
  hasDependencies: boolean | null,
): { tabs: ViewTab[]; active: ViewTab } {
  const showDependencies =
    hasDependencies === true || (hasDependencies === null && requested === "dependencies");
  const tabs = VIEW_TABS.filter((tab) => tab !== "dependencies" || showDependencies);
  return { tabs, active: tabs.includes(requested) ? requested : "data" };
}
