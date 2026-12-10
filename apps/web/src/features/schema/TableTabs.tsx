import { useLocation } from "wouter";
import { TABLE_TABS, type TableTab, tableHref } from "../explorer/paths.ts";

const LABELS: Record<TableTab, string> = {
  data: "Data",
  structure: "Structure",
  indexes: "Indexes",
  "foreign-keys": "Foreign keys",
  triggers: "Triggers",
  ddl: "DDL",
};

export const tabId = (tab: TableTab) => `table-tab-${tab}`;
export const PANEL_ID = "table-tabpanel";

interface TableTabsProps {
  target: string;
  db: string;
  schema: string | null;
  table: string;
  active: TableTab;
}

/** Tabs in the ARIA pattern: the active tab is in the tab order, arrows move between them. */
export function TableTabs({ target, db, schema, table, active }: TableTabsProps) {
  const [, navigate] = useLocation();

  function select(tab: TableTab) {
    navigate(tableHref(target, db, schema, table, tab), { replace: true });
    requestAnimationFrame(() => document.getElementById(tabId(tab))?.focus());
  }

  function onKeyDown(event: React.KeyboardEvent) {
    const at = TABLE_TABS.indexOf(active);
    const last = TABLE_TABS.length - 1;
    const next =
      event.key === "ArrowRight"
        ? (at + 1) % TABLE_TABS.length
        : event.key === "ArrowLeft"
          ? (at + last) % TABLE_TABS.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    const tab = next === null ? undefined : TABLE_TABS[next];
    if (tab === undefined) return;
    event.preventDefault();
    select(tab);
  }

  return (
    <div role="tablist" aria-label="Table sections" className="flex gap-1 border-b border-rule">
      {TABLE_TABS.map((tab) => (
        <button
          key={tab}
          id={tabId(tab)}
          type="button"
          role="tab"
          aria-selected={tab === active}
          aria-controls={PANEL_ID}
          tabIndex={tab === active ? 0 : -1}
          onClick={() => select(tab)}
          onKeyDown={onKeyDown}
          className={`-mb-px border-b-2 px-4 py-2 font-medium ${
            tab === active ? "border-ink text-ink" : "border-transparent text-slate hover:text-ink"
          }`}
        >
          {LABELS[tab]}
        </button>
      ))}
    </div>
  );
}
