import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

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

interface Placement {
  top: number;
  right: number;
}

const GAP = 4;

/** Below the button, or above it when the viewport has no room below and more room above. */
export function menuPlacement(
  anchor: { top: number; bottom: number; right: number },
  menuHeight: number,
  viewport: { width: number; height: number },
): Placement {
  const below = viewport.height - anchor.bottom - GAP;
  const flip = below < menuHeight && anchor.top > below;
  const top = flip ? Math.max(GAP, anchor.top - menuHeight - GAP) : anchor.bottom + GAP;
  return { top, right: Math.max(GAP, viewport.width - anchor.right) };
}

/** A row's "more actions" menu. The tree row opens it too, with the Menu key or Shift+F10. */
export function RowMenu({ subject, items, open, onOpenChange }: RowMenuProps) {
  const [active, setActive] = useState<RowMenuItem | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<Placement | null>(null);

  // The list is portaled and fixed so the sidebar's scroll container can't clip it.
  useLayoutEffect(() => {
    if (!open || button.current === null || list.current === null) {
      setPlacement(null);
      return;
    }
    setPlacement(
      menuPlacement(button.current.getBoundingClientRect(), list.current.offsetHeight, {
        width: window.innerWidth,
        height: window.innerHeight,
      }),
    );
  }, [open]);

  useEffect(() => {
    if (open && placement !== null) {
      list.current?.querySelector<HTMLElement>("button")?.focus();
    }
  }, [open, placement]);

  useEffect(() => {
    if (!open) return;
    const dismiss = () => onOpenChange(false);
    function outside(event: Event) {
      const target = event.target as Node;
      if (!root.current?.contains(target) && !list.current?.contains(target)) dismiss();
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    window.addEventListener("resize", dismiss);
    window.addEventListener("scroll", dismiss, true);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("scroll", dismiss, true);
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
      {open &&
        createPortal(
          <div
            ref={list}
            role="menu"
            aria-label={`Actions for ${subject}`}
            style={{
              position: "fixed",
              top: placement?.top ?? 0,
              right: placement?.right ?? 0,
              visibility: placement === null ? "hidden" : "visible",
            }}
            className="z-50 flex min-w-40 flex-col rounded-md border border-rule bg-white py-1 shadow-lg"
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
          </div>,
          document.body,
        )}
      {active?.render(() => setActive(null))}
    </div>
  );
}
