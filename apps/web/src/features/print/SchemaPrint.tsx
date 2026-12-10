import "./print.css";
import type { RoutinesSummary, SchemaOverview } from "@dpilot/shared";
import { type ReactNode, useState } from "react";
import { Link } from "wouter";
import { useOverview, useRoutinesSummary } from "../../api/definitions.ts";
import { buttonClass } from "../../ui/button.ts";
import { Fact, Facts } from "../../ui/Facts.tsx";
import { databaseHref } from "../explorer/paths.ts";
import { ErrorLine, useTarget } from "../explorer/ServerOverview.tsx";
import {
  definitionNote,
  fkActions,
  generatedText,
  indexKind,
  keyMarker,
  markdownFileName,
  type PrintTable,
  printTables,
  printTitle,
  referencedByNote,
  refTableName,
  routineKindLabel,
  routineSignature,
  schemaMarkdown,
  viewComment,
} from "./markdown.ts";

interface SchemaPrintProps {
  target: string;
  db: string;
  schema: string | null;
}

function downloadText(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function SchemaPrint({ target, db, schema }: SchemaPrintProps) {
  const state = useTarget(target);
  const label = state.status === "found" ? state.summary.label : target;
  const [bodies, setBodies] = useState(false);
  const overview = useOverview(target, db, schema);
  const summary = useRoutinesSummary(target, db, schema, bodies);
  const generatedAt = new Date(Math.max(overview.dataUpdatedAt, summary.dataUpdatedAt));
  const ready = overview.data !== undefined && summary.data !== undefined;
  const where = schema === null ? db : `${db} · ${schema}`;

  return (
    <div className="flex flex-col gap-8">
      <header data-print-hide className="flex flex-col gap-4">
        <div>
          <Link href={databaseHref(target, db)} className={buttonClass.quiet}>
            Back to {db}
          </Link>
          <h1 className="mt-3 text-2xl font-semibold tracking-tight">Print schema</h1>
          <p className="mt-1 font-mono text-slate break-all">{`${where} on ${label}`}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={bodies}
              onChange={(event) => setBodies(event.target.checked)}
            />
            Include routine bodies
          </label>
          <span className="h-6 border-l border-rule" aria-hidden />
          <button
            type="button"
            disabled={!ready}
            onClick={() => window.print()}
            className={buttonClass.secondary}
          >
            Print / Save as PDF
          </button>
          <button
            type="button"
            disabled={!ready}
            onClick={() => {
              if (overview.data === undefined || summary.data === undefined) return;
              const text = schemaMarkdown({
                target: label,
                overview: overview.data,
                summary: summary.data,
                generatedAt,
                bodies,
              });
              downloadText(text, markdownFileName(db, schema));
            }}
            className={buttonClass.secondary}
          >
            Download Markdown
          </button>
        </div>
      </header>
      {overview.data === undefined ? (
        overview.isPending ? (
          <p className="text-slate">Loading…</p>
        ) : (
          <ErrorLine error={overview.error} onRetry={() => void overview.refetch()} />
        )
      ) : summary.data === undefined ? (
        summary.isPending ? (
          <p className="text-slate">Loading…</p>
        ) : (
          <ErrorLine error={summary.error} onRetry={() => void summary.refetch()} />
        )
      ) : (
        <PrintDocument
          label={label}
          overview={overview.data}
          summary={summary.data}
          generatedAt={generatedAt}
          bodies={bodies}
        />
      )}
    </div>
  );
}

interface PrintDocumentProps {
  label: string;
  overview: SchemaOverview;
  summary: RoutinesSummary;
  generatedAt: Date;
  bodies: boolean;
}

const SECTION_HEADING = "border-b border-ink pb-2 text-2xl font-semibold tracking-tight";
const OBJECT_HEADING = "font-mono text-xl font-semibold break-all";
const PART_HEADING = "mt-4 mb-1 text-sm font-semibold text-slate";

/** The same content as the Markdown download: header, contents, tables, views, routines. */
function PrintDocument({ label, overview, summary, generatedAt, bodies }: PrintDocumentProps) {
  const tables = printTables(overview);
  return (
    <article className="print-page flex flex-col gap-12">
      <header className="flex flex-col gap-6">
        <h1 className="font-mono text-4xl font-semibold tracking-tight break-all">
          {printTitle(overview)}
        </h1>
        <Facts title="About this document">
          <Fact term="Server">{`${label}, version ${overview.serverVersion}`}</Fact>
          <Fact term="Database" mono>
            {overview.db}
          </Fact>
          {overview.schema !== null && (
            <Fact term="Schema" mono>
              {overview.schema}
            </Fact>
          )}
          <Fact term="Generated">{generatedText(generatedAt)}</Fact>
        </Facts>
      </header>

      <nav aria-label="Contents" className="print-section">
        <h2 className={SECTION_HEADING}>Contents</h2>
        <ul className="mt-4 flex flex-col gap-3">
          <ContentsGroup
            title="Tables"
            items={tables.map((entry, i) => ({ id: `print-table-${i}`, text: entry.table.name }))}
          />
          <ContentsGroup
            title="Views"
            items={summary.views.map((view, i) => ({ id: `print-view-${i}`, text: view.name }))}
          />
          <ContentsGroup
            title="Routines"
            items={summary.routines.map((routine, i) => ({
              id: `print-routine-${i}`,
              text: routineSignature(routine),
              kind: routineKindLabel(routine),
            }))}
          />
        </ul>
      </nav>

      <section aria-labelledby="print-tables" className="flex flex-col gap-10">
        <h2 id="print-tables" className={SECTION_HEADING}>
          Tables
        </h2>
        {tables.length === 0 && <p className="text-slate">None.</p>}
        {tables.map((entry, i) => (
          <TableSection
            key={entry.table.name}
            id={`print-table-${i}`}
            overview={overview}
            entry={entry}
          />
        ))}
      </section>

      <section aria-labelledby="print-views" className="flex flex-col gap-10">
        <h2 id="print-views" className={SECTION_HEADING}>
          Views
        </h2>
        {summary.views.length === 0 && <p className="text-slate">None.</p>}
        {summary.views.map((view, i) => {
          const comment = viewComment(overview, view);
          const empty = view.definition.trim() === "";
          return (
            <section key={view.name} id={`print-view-${i}`} className="flex flex-col gap-2">
              <h3 className={OBJECT_HEADING}>{view.name}</h3>
              {comment !== "" && <p>{comment}</p>}
              {view.materialized && <p className="text-slate">Materialized view.</p>}
              {empty ? (
                <p className="text-slate">The server didn't report a definition.</p>
              ) : (
                <Definition note={definitionNote(overview, "view")} text={view.definition} />
              )}
            </section>
          );
        })}
      </section>

      <section aria-labelledby="print-routines" className="flex flex-col gap-10">
        <h2 id="print-routines" className={SECTION_HEADING}>
          Routines
        </h2>
        {summary.routines.length === 0 && <p className="text-slate">None.</p>}
        {summary.routines.map((routine, i) => {
          const body = routine.definition ?? "";
          return (
            <section
              key={JSON.stringify(routine.ref)}
              id={`print-routine-${i}`}
              className="flex flex-col gap-2"
            >
              <h3 className="text-xl font-semibold">
                {routineKindLabel(routine)}{" "}
                <span className="font-mono break-all">{routine.ref.name}</span>
              </h3>
              <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1">
                <dt className="text-slate">Signature</dt>
                <dd className="font-mono text-sm break-all">{routineSignature(routine)}</dd>
                {routine.returns !== null && (
                  <>
                    <dt className="text-slate">Returns</dt>
                    <dd className="font-mono text-sm break-all">{routine.returns}</dd>
                  </>
                )}
              </dl>
              {routine.comment !== "" && <p>{routine.comment}</p>}
              {bodies &&
                (body.trim() === "" ? (
                  <p className="text-slate">The server didn't report a body.</p>
                ) : (
                  <Definition note={definitionNote(overview, "routine")} text={body} />
                ))}
            </section>
          );
        })}
      </section>
    </article>
  );
}

interface ContentsItem {
  id: string;
  text: string;
  kind?: string;
}

function ContentsGroup({ title, items }: { title: string; items: ContentsItem[] }) {
  return (
    <li>
      <span className="font-medium">{`${title} (${items.length})`}</span>
      {items.length > 0 && (
        <ul className="mt-1 columns-1 gap-8 pl-5 sm:columns-2">
          {items.map((item) => (
            <li key={item.id} className="break-inside-avoid">
              {item.kind !== undefined && <span className="text-slate">{item.kind} </span>}
              <a href={`#${item.id}`} className="font-mono text-sm break-all hover:underline">
                {item.text}
              </a>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function Definition({ note, text }: { note: string | null; text: string }) {
  return (
    <>
      {note !== null && <p className="text-sm text-slate">{note}</p>}
      <pre className="overflow-x-auto border border-rule bg-white/50 p-3 font-mono text-sm whitespace-pre-wrap break-all">
        {text.replace(/\s+$/, "")}
      </pre>
    </>
  );
}

function TableSection({
  id,
  overview,
  entry,
}: {
  id: string;
  overview: SchemaOverview;
  entry: PrintTable;
}) {
  const { table } = entry;
  return (
    <section id={id} className="print-section flex flex-col gap-2">
      <h3 className={OBJECT_HEADING}>{table.name}</h3>
      {table.comment !== "" && <p>{table.comment}</p>}
      <Part title="Columns">
        <div className="overflow-x-auto">
          <table className="print-table w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-rule text-slate">
                {["Column", "Type", "Nullable", "Default", "Key", "Comment"].map((heading) => (
                  <th key={heading} scope="col" className="py-1.5 pr-4 font-medium">
                    {heading}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-rule">
              {table.columns.map((column) => (
                <tr key={column.name} className="align-top">
                  <td className="py-1.5 pr-4 font-mono break-all">{column.name}</td>
                  <td className="py-1.5 pr-4 font-mono break-all">{column.type}</td>
                  <td className="py-1.5 pr-4">{column.nullable ? "yes" : "no"}</td>
                  <td className="py-1.5 pr-4 font-mono break-all">{column.default ?? ""}</td>
                  <td className="py-1.5 pr-4 whitespace-nowrap">{keyMarker(entry, column)}</td>
                  <td className="py-1.5 text-slate">{column.comment}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Part>
      {table.indexes.length > 0 && (
        <Part title="Indexes">
          <ul className="flex flex-col gap-1 text-sm">
            {table.indexes.map((index) => {
              const kind = indexKind(index);
              return (
                <li key={index.name}>
                  <Mono>{index.name}</Mono>: {kind === null ? "" : `${kind} `}
                  <Columns names={index.columns} />
                </li>
              );
            })}
          </ul>
        </Part>
      )}
      {entry.outgoing.length > 0 && (
        <Part title="References">
          <ul className="flex flex-col gap-1 text-sm">
            {entry.outgoing.map((fk) => (
              <li key={fk.name}>
                <Mono>{fk.name}</Mono>: <Columns names={fk.columns} /> to{" "}
                <Mono>{refTableName(overview, fk)}</Mono> <Columns names={fk.refColumns} />,{" "}
                {fkActions(fk)}
              </li>
            ))}
          </ul>
        </Part>
      )}
      {entry.incoming.length > 0 && (
        <Part title="Referenced by">
          <p className="mb-1 text-sm text-slate">{referencedByNote(overview)}</p>
          <ul className="flex flex-col gap-1 text-sm">
            {entry.incoming.map((fk) => (
              <li key={`${fk.table}\u0000${fk.name}`}>
                <Mono>{fk.name}</Mono>: <Mono>{fk.table}</Mono> <Columns names={fk.columns} /> to{" "}
                <Columns names={fk.refColumns} />, {fkActions(fk)}
              </li>
            ))}
          </ul>
        </Part>
      )}
    </section>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h4 className={PART_HEADING}>{title}</h4>
      {children}
    </div>
  );
}

function Mono({ children }: { children: ReactNode }) {
  return <span className="font-mono break-all">{children}</span>;
}

/** Each name with a key that stays unique when a name repeats, and whether it comes first. */
function keyedNames(names: readonly string[]): { key: string; name: string; first: boolean }[] {
  const seen = new Map<string, number>();
  const keyed: { key: string; name: string; first: boolean }[] = [];
  for (const name of names) {
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    keyed.push({ key: `${name}#${count}`, name, first: keyed.length === 0 });
  }
  return keyed;
}

function Columns({ names }: { names: readonly string[] }) {
  return (
    <span>
      (
      {keyedNames(names).map((item) => (
        <span key={item.key}>
          {!item.first && ", "}
          <Mono>{item.name}</Mono>
        </span>
      ))}
      )
    </span>
  );
}
