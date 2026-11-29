import type { TableRef } from "@dpilot/shared";
import type { ReactNode } from "react";
import { useDesign } from "../../api/schema.ts";
import { Fact, Facts } from "../../ui/Facts.tsx";
import { ErrorLine } from "../explorer/ServerOverview.tsx";
import { describeAction, describeDefault, describeExtras, describeIndexPart } from "./present.ts";

interface StructureTabProps {
  target: string;
  db: string;
  tableRef: TableRef;
}

const headerClass = "py-2 pr-4 font-medium";
const cellClass = "py-2 pr-4 align-top font-mono [overflow-wrap:anywhere]";

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h2 id={id} className="border-b border-rule pb-2 text-lg font-semibold">
        {title}
      </h2>
      <ul className="flex flex-col gap-2">{children}</ul>
    </section>
  );
}

export function StructureTab({ target, db, tableRef }: StructureTabProps) {
  const design = useDesign(target, db, tableRef);

  if (design.data === undefined) {
    return design.isPending ? (
      <p className="text-slate">Loading structure…</p>
    ) : (
      <ErrorLine error={design.error} onRetry={() => void design.refetch()} />
    );
  }
  const {
    columns,
    primaryKey,
    checks,
    options,
    comment,
    indexes,
    foreignKeys,
    incomingForeignKeys,
    triggers,
  } = design.data;
  const keyColumns = new Set(primaryKey?.columns ?? []);

  return (
    <div className="flex flex-col gap-8">
      <Facts title="Table">
        {options.engine !== null && (
          <Fact term="Engine" mono>
            {options.engine}
          </Fact>
        )}
        {options.collation !== null && (
          <Fact term="Collation" mono>
            {options.collation}
          </Fact>
        )}
        <Fact term="Comment">{comment === "" ? "—" : comment}</Fact>
      </Facts>

      <section aria-labelledby="structure-columns" className="flex flex-col gap-3">
        <h2 id="structure-columns" className="border-b border-rule pb-2 text-lg font-semibold">
          Columns
        </h2>
        {columns.length === 0 ? (
          <p className="border border-dashed border-rule p-6 text-slate">
            This table has no columns.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-rule text-slate">
                  <th scope="col" className={headerClass}>
                    Name
                  </th>
                  <th scope="col" className={headerClass}>
                    Type
                  </th>
                  <th scope="col" className={headerClass}>
                    Null
                  </th>
                  <th scope="col" className={headerClass}>
                    Default
                  </th>
                  <th scope="col" className={headerClass}>
                    Extra
                  </th>
                  <th scope="col" className={headerClass}>
                    Comment
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rule">
                {columns.map((column) => (
                  <tr key={column.name}>
                    <th scope="row" className={`${cellClass} text-left font-semibold`}>
                      {column.name}
                      {keyColumns.has(column.name) && (
                        <span className="ml-2 rounded-sm border border-ink/30 px-1 font-sans text-xs font-medium">
                          PK
                        </span>
                      )}
                    </th>
                    <td className={cellClass}>{column.type}</td>
                    <td className={cellClass}>{column.nullable ? "yes" : "no"}</td>
                    <td className={cellClass}>{describeDefault(column.default)}</td>
                    <td className={cellClass}>{describeExtras(column).join(", ") || "—"}</td>
                    <td className="py-2 align-top text-slate">{column.comment || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {indexes.length > 0 && (
        <Section id="structure-indexes" title="Indexes">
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
        <Section id="structure-fks" title="Foreign keys">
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
        <Section id="structure-referenced" title="Referenced by">
          {incomingForeignKeys.map((fk) => (
            <li key={`${fk.fromSchema}.${fk.fromTable}.${fk.name}`} className="font-mono text-sm">
              <span className="font-semibold">{fk.fromTable}</span>
              {` (${fk.columns.join(", ")}) → (${fk.refColumns.join(", ")}) via ${fk.name}`}
            </li>
          ))}
        </Section>
      )}

      {triggers.length > 0 && (
        <Section id="structure-triggers" title="Triggers">
          {triggers.map((trigger) => (
            <li key={trigger.name} className="font-mono text-sm">
              <span className="font-semibold">{trigger.name}</span>
              {` ${trigger.timing} ${trigger.events.join(" or ")}`}
            </li>
          ))}
        </Section>
      )}

      {checks.length > 0 && (
        <Section id="structure-checks" title="Checks">
          {checks.map((check) => (
            <li key={check.name} className="font-mono text-sm">
              <span className="font-semibold">{check.name}</span>
              {": "}
              {check.expression}
            </li>
          ))}
        </Section>
      )}
    </div>
  );
}
