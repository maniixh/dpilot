import type { SchemaOptions, TableDesign, TableDraft } from "@dpilot/shared";
import { cellInputClass } from "../../ui/form.tsx";
import { addCheck, removeCheck, updateCheck } from "./draft-model.ts";

interface ChecksEditorProps {
  draft: TableDraft;
  base: TableDesign | null;
  features: SchemaOptions["features"];
  onEdit: (change: (draft: TableDraft) => TableDraft) => void;
}

const remove =
  "rounded-sm px-2 py-1 text-sm font-medium text-slate underline-offset-4 hover:text-down hover:underline";

function nextName(draft: TableDraft): string {
  const used = new Set(draft.checks.map((check) => check.name));
  let n = 1;
  while (used.has(`check_${n}`)) n += 1;
  return `check_${n}`;
}

export function ChecksEditor({ draft, base, features, onEdit }: ChecksEditorProps) {
  const lockOf = (originalName: string | null): string | null => {
    const original = base?.checks.find((check) => check.name === originalName);
    return original === undefined || original.editable
      ? null
      : (original.reason ?? "This check can't be edited.");
  };

  return (
    <section aria-labelledby="structure-checks" className="flex flex-col gap-3">
      <h2 id="structure-checks" className="border-b border-rule pb-2 text-lg font-semibold">
        Checks
      </h2>
      {draft.checks.length === 0 && (
        <p className="text-slate">
          {features.checks
            ? "No checks. A check rejects rows whose values break a rule."
            : "This server version doesn't enforce check constraints."}
        </p>
      )}
      <ul className="flex flex-col gap-3">
        {draft.checks.map((check, index) => {
          const lock = lockOf(check.originalName);
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: checks have no stable id, and a rename must keep focus
            <li key={index} className="flex flex-col gap-1">
              {lock === null ? (
                <div className="grid grid-cols-[minmax(8rem,1fr)_minmax(12rem,3fr)_auto] items-center gap-2">
                  <input
                    aria-label={`Name of check ${check.name || index + 1}`}
                    value={check.name}
                    spellCheck={false}
                    onChange={(event) =>
                      onEdit((d) => updateCheck(d, index, { name: event.target.value }))
                    }
                    className={cellInputClass}
                  />
                  <input
                    aria-label={`Expression of check ${check.name || index + 1}`}
                    value={check.expression}
                    spellCheck={false}
                    placeholder="price > 0"
                    onChange={(event) =>
                      onEdit((d) => updateCheck(d, index, { expression: event.target.value }))
                    }
                    className={cellInputClass}
                  />
                  <button
                    type="button"
                    aria-label={`Remove check ${check.name || index + 1}`}
                    onClick={() => onEdit((d) => removeCheck(d, index))}
                    className={remove}
                  >
                    Remove
                  </button>
                </div>
              ) : (
                <div className="flex items-baseline justify-between gap-3">
                  <p className="font-mono text-sm">
                    <span className="font-semibold">{check.name}</span>: {check.expression}
                  </p>
                  <button
                    type="button"
                    aria-label={`Remove check ${check.name}`}
                    onClick={() => onEdit((d) => removeCheck(d, index))}
                    className={remove}
                  >
                    Remove
                  </button>
                </div>
              )}
              {lock !== null && <p className="text-sm text-slate">Can't be edited: {lock}</p>}
            </li>
          );
        })}
      </ul>
      <div>
        <button
          type="button"
          disabled={!features.checks}
          title={features.checks ? undefined : "This server version doesn't enforce checks."}
          onClick={() =>
            onEdit((d) => addCheck(d, { name: nextName(d), expression: "", originalName: null }))
          }
          className="rounded-md border border-ink/30 px-3 py-1.5 text-sm font-medium hover:border-ink hover:bg-white/50 disabled:cursor-not-allowed disabled:opacity-60"
        >
          Add check
        </button>
      </div>
    </section>
  );
}
