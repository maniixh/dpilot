import type { Dialect, DraftIndex, SchemaOptions, TableDraft } from "@dpilot/shared";
import { useId } from "react";
import { cellInputClass } from "../../ui/form.tsx";
import {
  addButtonClass,
  moveButtonClass,
  removeButtonClass,
  selectClass,
} from "./editor-styles.ts";
import {
  addIndexPart,
  canBeUnique,
  type IndexMethod,
  indexKinds,
  moveIndexPart,
  partCapabilities,
  removeIndexPart,
  setIndexMethod,
  slotKeys,
  updateIndexPart,
} from "./key-model.ts";
import { describeIndexPart } from "./present.ts";

const KIND_LABEL: Record<IndexMethod, string> = {
  btree: "B-tree",
  hash: "Hash",
  gin: "GIN",
  gist: "GiST",
  brin: "BRIN",
  fulltext: "Full-text",
  spatial: "Spatial",
};

interface IndexFieldsProps {
  index: DraftIndex;
  draft: TableDraft;
  dialect: Dialect;
  options: SchemaOptions;
  onChange: (change: (index: DraftIndex) => DraftIndex) => void;
}

/** The inputs of an editable index: kind, unique, and its ordered column parts. */
export function IndexFields({ index, draft, dialect, options, onChange }: IndexFieldsProps) {
  const uid = useId();
  const kinds = indexKinds(dialect);
  const kindChoices = kinds.includes(index.method) ? kinds : [...kinds, index.method];
  const defaultConfig = options.fulltextConfigs.includes("english")
    ? "english"
    : (options.fulltextConfigs[0] ?? "english");
  const label = index.name || "new index";
  const columns = draft.columns.map((column) => column.name).filter((name) => name !== "");
  const free = columns.find((name) => !index.parts.some((p) => "column" in p && p.column === name));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <div className="flex flex-col gap-1">
          <label htmlFor={`${uid}-kind`} className="text-sm font-medium">
            Kind
          </label>
          <select
            id={`${uid}-kind`}
            value={index.method}
            onChange={(event) =>
              onChange((i) =>
                setIndexMethod(dialect, i, event.target.value as IndexMethod, defaultConfig),
              )
            }
            className={`${selectClass} w-auto!`}
          >
            {kindChoices.map((kind) => (
              <option key={kind} value={kind}>
                {KIND_LABEL[kind]}
              </option>
            ))}
          </select>
        </div>
        {dialect === "postgres" && index.method === "fulltext" && (
          <div className="flex flex-col gap-1">
            <label htmlFor={`${uid}-config`} className="text-sm font-medium">
              Text search configuration
            </label>
            <select
              id={`${uid}-config`}
              value={index.fulltextConfig ?? defaultConfig}
              onChange={(event) => onChange((i) => ({ ...i, fulltextConfig: event.target.value }))}
              className={`${selectClass} w-auto!`}
            >
              {fulltextChoices(options.fulltextConfigs, index.fulltextConfig).map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
        )}
        <label className="flex items-center gap-2 pb-1.5 text-sm font-medium">
          <input
            type="checkbox"
            checked={index.unique}
            disabled={!canBeUnique(dialect, index.method)}
            onChange={(event) => onChange((i) => ({ ...i, unique: event.target.checked }))}
          />
          Unique
        </label>
      </div>

      <PartsEditor
        index={index}
        label={label}
        dialect={dialect}
        columns={columns}
        onChange={onChange}
      />
      <div>
        <button
          type="button"
          disabled={free === undefined}
          title={free === undefined ? "Every column is already in this index." : undefined}
          onClick={() => free !== undefined && onChange((i) => addIndexPart(i, free))}
          className={addButtonClass}
        >
          Add column to {label}
        </button>
      </div>
    </div>
  );
}

function fulltextChoices(configs: readonly string[], current: string | null): string[] {
  return current === null || configs.includes(current) ? [...configs] : [...configs, current];
}

interface PartsEditorProps {
  index: DraftIndex;
  label: string;
  dialect: Dialect;
  columns: readonly string[];
  onChange: (change: (index: DraftIndex) => DraftIndex) => void;
}

function PartsEditor({ index, label, dialect, columns, onChange }: PartsEditorProps) {
  const keys = slotKeys(index.parts.length);
  const can = partCapabilities(dialect, index.method);
  const last = index.parts.length - 1;
  const usedElsewhere = (position: number) =>
    new Set(
      index.parts.flatMap((part, i) => (i !== position && "column" in part ? [part.column] : [])),
    );

  return (
    <ol className="flex flex-col gap-2" aria-label={`Columns of ${label}`}>
      {index.parts.map((part, position) => (
        <li key={keys[position]} className="flex flex-wrap items-center gap-2">
          <span className="w-6 text-sm text-slate" aria-hidden="true">
            {position + 1}.
          </span>
          {"column" in part ? (
            <>
              <select
                aria-label={`Column ${position + 1} of ${label}`}
                value={part.column}
                onChange={(event) =>
                  onChange((i) => updateIndexPart(i, position, { column: event.target.value }))
                }
                className={`${selectClass} w-48!`}
              >
                {withCurrent(columns, part.column).map((name) => (
                  <option key={name} value={name} disabled={usedElsewhere(position).has(name)}>
                    {name === "" ? "Choose a column" : name}
                  </option>
                ))}
              </select>
              {can.direction && (
                <select
                  aria-label={`Order of column ${position + 1} of ${label}`}
                  value={part.direction}
                  onChange={(event) =>
                    onChange((i) =>
                      updateIndexPart(i, position, {
                        direction: event.target.value === "desc" ? "desc" : "asc",
                      }),
                    )
                  }
                  className={`${selectClass} w-36!`}
                >
                  <option value="asc">Ascending</option>
                  <option value="desc">Descending</option>
                </select>
              )}
              {can.length && (
                <input
                  type="number"
                  min={1}
                  aria-label={`Prefix length of column ${position + 1} of ${label}`}
                  placeholder="Prefix length"
                  value={part.length ?? ""}
                  onChange={(event) =>
                    onChange((i) =>
                      updateIndexPart(i, position, {
                        length: event.target.value === "" ? null : Number(event.target.value),
                      }),
                    )
                  }
                  className={`${cellInputClass} w-36!`}
                />
              )}
            </>
          ) : (
            <code className="font-mono text-sm">{describeIndexPart(part)}</code>
          )}
          <span className="flex gap-1">
            <button
              type="button"
              aria-label={`Move column ${position + 1} of ${label} up`}
              disabled={position === 0}
              onClick={() => onChange((i) => moveIndexPart(i, position, position - 1))}
              className={moveButtonClass}
            >
              Up
            </button>
            <button
              type="button"
              aria-label={`Move column ${position + 1} of ${label} down`}
              disabled={position === last}
              onClick={() => onChange((i) => moveIndexPart(i, position, position + 1))}
              className={moveButtonClass}
            >
              Down
            </button>
            <button
              type="button"
              aria-label={`Remove column ${position + 1} from ${label}`}
              onClick={() => onChange((i) => removeIndexPart(i, position))}
              className={removeButtonClass}
            >
              Remove
            </button>
          </span>
        </li>
      ))}
    </ol>
  );
}

const withCurrent = (columns: readonly string[], current: string): string[] =>
  columns.includes(current) ? [...columns] : [current, ...columns];
