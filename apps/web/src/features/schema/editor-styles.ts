import { cellInputClass } from "../../ui/form.tsx";
import type { ColumnStatus } from "./draft-model.ts";

export const removeButtonClass =
  "rounded-sm px-2 py-1 text-sm font-medium text-slate underline-offset-4 hover:text-down hover:underline disabled:cursor-not-allowed disabled:no-underline disabled:opacity-40";

export const addButtonClass =
  "rounded-md border border-ink/30 px-3 py-1.5 text-sm font-medium hover:border-ink hover:bg-white/50 disabled:cursor-not-allowed disabled:opacity-60";

export const moveButtonClass =
  "rounded-sm px-2 py-1 text-sm font-medium text-slate underline-offset-4 hover:text-ink hover:underline disabled:cursor-not-allowed disabled:no-underline disabled:opacity-40";

export const selectClass = cellInputClass;

export const CARD_STATUS_STYLE: Record<ColumnStatus, string> = {
  new: "border-l-flag",
  changed: "border-l-flag",
  unchanged: "border-l-transparent",
};

export const STATUS_LABEL: Record<ColumnStatus, string | null> = {
  new: "New",
  changed: "Changed",
  unchanged: null,
};
