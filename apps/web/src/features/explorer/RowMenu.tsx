import { type ReactNode, useEffect, useRef, useState } from "react";

export interface RowMenuItem {
  label: string;
  danger?: boolean;
  /** The dialog or flow this item opens; rendered until it calls `close`. */
  render: (close: () => void) => ReactNode;
}

interface RowMenuProps {
  /** What the menu acts on, for its accessible name. */
  subject: string;
  items: readonly RowMenuItem[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** A row's "more actions" menu. The tree row opens it too, with the Menu key or Shift+F10. */
export function RowMenu({ subject, items, open, onOpenChange }: RowMenuProps) {
  const [active, setActive] = useState<RowMenuItem | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLElement>("button")?.focus();
    function outside(event: Event) {
      if (!root.current?.contains(event.target as Node)) onOpenChange(false);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open, onOpenChange]);

  function close(returnFocus: boolean) {
    onOpenChange(false);
    if (returnFocus) button.current?.focus();
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      close(true);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const entries = [...(list.current?.querySelectorAll<HTMLElement>("button") ?? [])];
    const at = entries.indexOf(document.activeElement as HTMLElement);
    const step = event.key === "ArrowDown" ? 1 : -1;
    entries[(at + step + entries.length) % entries.length]?.focus();
  }

  return (
    <div ref={root} className="relative shrink-0">
      <button
        ref={button}
        type="button"
        tabIndex={-1}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Actions for ${subject}`}
        onClick={() => onOpenChange(!open)}
        className="rounded-sm px-1.5 text-slate hover:text-ink focus-visible:opacity-100 [.tree-row:hover_&]:opacity-100 opacity-40"
      >
        <span aria-hidden>⋯</span>
      </button>
      {open && (
        <div
          ref={list}
          role="menu"
          aria-label={`Actions for ${subject}`}
          className="absolute right-0 z-20 mt-1 flex min-w-40 flex-col rounded-md border border-rule bg-white py-1 shadow-lg"
        >
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              onKeyDown={onKeyDown}
              onClick={() => {
                setActive(item);
                close(false);
              }}
              className={`px-3 py-1.5 text-left hover:bg-chart ${item.danger === true ? "text-down" : ""}`}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
      {active?.render(() => setActive(null))}
    </div>
  );
}
