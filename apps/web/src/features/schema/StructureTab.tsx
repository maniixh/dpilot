import type { Dialect } from "@dpilot/shared";
import type { ReactNode } from "react";
import { Link } from "wouter";
import { useSchemaOptions } from "../../api/schema.ts";
import { buttonClass } from "../../ui/button.ts";
import { type TableTab, tableHref } from "../explorer/paths.ts";
import { ErrorLine } from "../explorer/ServerOverview.tsx";
import { DraftEditor } from "./DraftEditor.tsx";
import { describeAction, describeIndexPart } from "./present.ts";
import type { TableDesigner } from "./use-table-designer.ts";

interface StructureTabProps {
  designer: TableDesigner;
  target: string;
  db: string;
  dialect: Dialect;
  /** A read-only connection shows the structure without any way to edit it. */
  readOnly: boolean;
}

function Section({
  id,
  title,
  link,
  children,
}: {
  id: string;
  title: string;
  link?: { href: string; label: string };
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-rule pb-2">
        <h2 id={id} className="text-lg font-semibold">
          {title}
        </h2>
        {link !== undefined && (
          <Link href={link.href} className={buttonClass.quiet}>
            {link.label}
          </Link>
        )}
      </div>
      <ul className="flex flex-col gap-2">{children}</ul>
    </section>
  );
}

export function StructureTab({ designer, target, db, dialect, readOnly }: StructureTabProps) {
  const options = useSchemaOptions(target, db);
  const { base, draft, query } = designer;

  if (base === null || draft === null) {
    return query.isPending ? (
      <p className="text-slate">Loading structure…</p>
    ) : (
      <ErrorLine error={query.error} onRetry={() => void query.refetch()} />
    );
  }
  if (options.data === undefined) {
    return options.isPending ? (
      <p className="text-slate">Loading structure…</p>
    ) : (
      <ErrorLine error={options.error} onRetry={() => void options.refetch()} />
    );
  }
  const { indexes, foreignKeys, incomingForeignKeys, triggers } = base;
  const tabLink = (tab: TableTab, label: string) => ({
    href: tableHref(target, db, base.ref.schema, base.ref.table, tab),
    label,
  });

  return (
    <div className="flex flex-col gap-8">
      <fieldset disabled={readOnly} className="min-w-0 border-0 p-0">
        <DraftEditor
          draft={draft}
          base={base}
          dialect={dialect}
          options={options.data}
          onEdit={designer.edit}
        />
      </fieldset>

      {indexes.length > 0 && (
        <Section
          id="structure-indexes"
          title="Indexes"
          link={tabLink("indexes", "Edit in the Indexes tab")}
        >
          {indexes.map((index) => (
            <li key={index.name} className="font-mono text-sm">
              <span className="font-semibold">{index.name}</span>
              {` ${index.unique ? "unique " : ""}${index.method} (`}
              {index.parts.map(describeIndexPart).join(", ")})
              {index.predicate !== null && ` where ${index.predicate}`}
            </li>
          ))}
        </Section>
      )}

      {foreignKeys.length > 0 && (
        <Section
          id="structure-fks"
          title="Foreign keys"
          link={tabLink("foreign-keys", "Edit in the Foreign keys tab")}
        >
          {foreignKeys.map((fk) => (
            <li key={fk.name} className="font-mono text-sm">
              <span className="font-semibold">{fk.name}</span>
              {`: (${fk.columns.join(", ")}) → ${fk.refSchema === null ? "" : `${fk.refSchema}.`}`}
              {`${fk.refTable} (${fk.refColumns.join(", ")}), on delete `}
              {`${describeAction(fk.onDelete)}, on update ${describeAction(fk.onUpdate)}`}
            </li>
          ))}
        </Section>
      )}

      {incomingForeignKeys.length > 0 && (
        <Section
          id="structure-referenced"
          title="Referenced by"
          link={tabLink("foreign-keys", "Open in the Foreign keys tab")}
        >
          {incomingForeignKeys.map((fk) => (
            <li key={`${fk.fromSchema}.${fk.fromTable}.${fk.name}`} className="font-mono text-sm">
              <span className="font-semibold">{fk.fromTable}</span>
              {` (${fk.columns.join(", ")}) → (${fk.refColumns.join(", ")}) via ${fk.name}`}
            </li>
          ))}
        </Section>
      )}

      {triggers.length > 0 && (
        <Section
          id="structure-triggers"
          title="Triggers"
          link={tabLink(
            "triggers",
            readOnly ? "Open in the Triggers tab" : "Edit in the Triggers tab",
          )}
        >
          {triggers.map((trigger) => (
            <li key={trigger.name} className="font-mono text-sm">
              <span className="font-semibold">{trigger.name}</span>
              {` ${trigger.timing} ${trigger.events.join(" or ")}`}
            </li>
          ))}
        </Section>
      )}
    </div>
  );
}
