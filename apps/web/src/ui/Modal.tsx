import { type ReactNode, useEffect, useId, useRef } from "react";

interface ModalProps {
  title: string;
  /** Called however the dialog closes: Esc or a button that calls `close`. */
  onClose: () => void;
  children: (close: () => void) => ReactNode;
  wide?: boolean;
  /** False keeps the dialog open: Esc is refused, and `close` does nothing. */
  dismissible?: boolean;
}

/** Native modal dialog: the browser traps focus and gives it back to the opener on close. */
export function Modal({ title, onClose, children, wide = false, dismissible = true }: ModalProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const canDismiss = useRef(dismissible);
  canDismiss.current = dismissible;

  useEffect(() => {
    const element = dialog.current;
    if (element !== null && !element.open) element.showModal();
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onCancel={(event) => {
        if (!dismissible) event.preventDefault();
      }}
      onClose={() => {
        // A second Esc without a click in between closes the dialog even after preventDefault.
        if (!canDismiss.current && dialog.current !== null) dialog.current.showModal();
        else onClose();
      }}
      className={`m-auto max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-md bg-chart p-6 text-ink shadow-xl backdrop:bg-ink/40 ${
        wide ? "w-[min(48rem,calc(100vw-2rem))]" : "w-[min(32rem,calc(100vw-2rem))]"
      }`}
    >
      <h2 id={titleId} className="text-xl font-semibold">
        {title}
      </h2>
      {children(() => {
        if (canDismiss.current) dialog.current?.close();
      })}
    </dialog>
  );
}
