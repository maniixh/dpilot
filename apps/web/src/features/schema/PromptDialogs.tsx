import { type FormEvent, type ReactNode, useId, useState } from "react";
import { buttonClass } from "../../ui/button.ts";
import { inputClass } from "../../ui/form.tsx";
import { Modal } from "../../ui/Modal.tsx";
import { confirmNameMatches } from "./ops-model.ts";

interface PromptProps {
  title: string;
  onCancel: () => void;
  children: ReactNode;
  submitLabel: string;
  danger?: boolean;
  canSubmit: boolean;
  onSubmit: () => void;
}

/** A dialog with a form, Cancel, and a submit button that stays off until the form is valid. */
export function PromptDialog(props: PromptProps) {
  function submit(event: FormEvent) {
    event.preventDefault();
    if (props.canSubmit) props.onSubmit();
  }
  return (
    <Modal title={props.title} onClose={props.onCancel}>
      {(close) => (
        <form onSubmit={submit} className="mt-4 flex flex-col gap-4">
          {props.children}
          <div className="mt-2 flex justify-end gap-3">
            <button type="button" onClick={close} className={buttonClass.secondary}>
              Cancel
            </button>
            <button
              type="submit"
              disabled={!props.canSubmit}
              className={props.danger === true ? buttonClass.danger : buttonClass.primary}
            >
              {props.submitLabel}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}

export function NameField({
  label,
  value,
  onChange,
  hint,
  autoFocus = true,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: ReactNode;
  autoFocus?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-semibold">
        {label}
      </label>
      <input
        id={id}
        value={value}
        // biome-ignore lint/a11y/noAutofocus: the dialog exists to fill in this field
        autoFocus={autoFocus}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => onChange(event.target.value)}
        className={inputClass}
      />
      {hint !== undefined && <p className="text-sm text-slate">{hint}</p>}
    </div>
  );
}

export function RenameDialog(props: {
  title: string;
  current: string;
  onSubmit: (to: string) => void;
  onCancel: () => void;
}) {
  const [to, setTo] = useState(props.current);
  const next = to.trim();
  return (
    <PromptDialog
      title={props.title}
      onCancel={props.onCancel}
      submitLabel="Preview rename"
      canSubmit={next !== "" && next !== props.current}
      onSubmit={() => props.onSubmit(next)}
    >
      <NameField label="New name" value={to} onChange={setTo} />
    </PromptDialog>
  );
}

/** Dropping something big asks for its exact name first. */
export function DropDialog(props: {
  title: string;
  name: string;
  consequence: string;
  extra?: ReactNode;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const [typed, setTyped] = useState("");
  return (
    <PromptDialog
      title={props.title}
      onCancel={props.onCancel}
      submitLabel="Preview drop"
      danger
      canSubmit={confirmNameMatches(typed, props.name)}
      onSubmit={props.onSubmit}
    >
      <p className="border-l-2 border-down pl-4">{props.consequence}</p>
      {props.extra}
      <NameField
        label={`Type ${props.name} to confirm`}
        value={typed}
        onChange={setTyped}
        hint="Dpilot shows the exact statements before anything runs."
      />
    </PromptDialog>
  );
}
