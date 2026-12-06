import { useLocation } from "wouter";

export const SCREEN_PANEL_ID = "screen-tabpanel";
export const screenTabId = (tab: string) => `screen-tab-${tab}`;

interface ScreenTabsProps<T extends string> {
  label: string;
  tabs: readonly { id: T; label: string }[];
  active: T;
  hrefOf: (tab: T) => string;
}

/** Tabs in the ARIA pattern, like the table screen's: arrows move, the URL keeps the tab. */
export function ScreenTabs<T extends string>({ label, tabs, active, hrefOf }: ScreenTabsProps<T>) {
  const [, navigate] = useLocation();

  function select(tab: T) {
    navigate(hrefOf(tab), { replace: true });
    requestAnimationFrame(() => document.getElementById(screenTabId(tab))?.focus());
  }

  function onKeyDown(event: React.KeyboardEvent) {
    const at = tabs.findIndex((tab) => tab.id === active);
    const last = tabs.length - 1;
    const next =
      event.key === "ArrowRight"
        ? (at + 1) % tabs.length
        : event.key === "ArrowLeft"
          ? (at + last) % tabs.length
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    const tab = next === null ? undefined : tabs[next];
    if (tab === undefined) return;
    event.preventDefault();
    select(tab.id);
  }

  return (
    <div role="tablist" aria-label={label} className="flex gap-1 border-b border-rule">
      {tabs.map((tab) => (
        <button
          key={tab.id}
          id={screenTabId(tab.id)}
          type="button"
          role="tab"
          aria-selected={tab.id === active}
          aria-controls={SCREEN_PANEL_ID}
          tabIndex={tab.id === active ? 0 : -1}
          onClick={() => select(tab.id)}
          onKeyDown={onKeyDown}
          className={`-mb-px border-b-2 px-4 py-2 font-medium ${
            tab.id === active
              ? "border-ink text-ink"
              : "border-transparent text-slate hover:text-ink"
          }`}
        >
          {tab.label}
        </button>
      ))}
    </div>
  );
}
