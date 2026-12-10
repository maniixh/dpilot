import {
  type DatabaseEntry,
  type Dialect,
  dialectOf,
  type EngineId,
  getEngine,
  type TargetSummary,
} from "@dpilot/shared";
import { type ReactNode, useEffect } from "react";
import { Link, useLocation } from "wouter";
import { ApiError } from "../../api/client.ts";
import { useConnections } from "../../api/connections.ts";
import {
  useDatabases,
  useObjects,
  useSchemas,
  useServerInfo,
  useTargets,
} from "../../api/explorer.ts";
import { buttonClass } from "../../ui/button.ts";
import { Modal } from "../../ui/Modal.tsx";
import { DropDefinitionFlow } from "../routines/DropDefinitionFlow.tsx";
import type { DefinitionObject } from "../routines/definition-model.ts";
import { type NewDefinitionKind, newDefinitionKinds } from "../routines/templates.ts";
import {
  type DatabaseAction,
  DatabaseOpFlow,
  type SchemaAction,
  SchemaOpFlow,
} from "../schema/DatabaseDialogs.tsx";
import { type TableAction, TableOpFlow } from "../schema/TableOpFlow.tsx";
import {
  OBJECT_GROUPS,
  type ObjectEntry,
  type ObjectGroupKey,
  objectEntries,
} from "./object-entries.ts";
import {
  databaseHref,
  editDefinitionHref,
  editorHref,
  erdHref,
  newDefinitionHref,
  newTableHref,
  printHref,
  targetHref,
} from "./paths.ts";
import type { RowMenuItem } from "./RowMenu.tsx";
import { Tree, TreeEmpty, TreeNode, TreeStatus } from "./TreeNode.tsx";
import { nodeId } from "./tree-model.ts";

export function errorText(error: Error | null): string | null {
  if (error === null) return null;
  return error instanceof ApiError ? error.message : "Dpilot couldn't load this.";
}

interface LevelQuery {
  isPending: boolean;
  error: Error | null;
  refetch: () => unknown;
}

/** Shows a level's loading or error line, or its content once loaded. */
function Level<T>({
  query,
  data,
  children,
}: {
  query: LevelQuery;
  data: T | undefined;
  children: (data: T) => ReactNode;
}) {
  if (data === undefined) {
    return (
      <TreeStatus
        loading={query.isPending}
        error={errorText(query.error)}
        onRetry={() => void query.refetch()}
      />
    );
  }
  return children(data);
}

export function Sidebar() {
  const targets = useTargets();
  const data = targets.data;

  return (
    <nav aria-label="Browse" className="flex flex-col gap-6">
      <section aria-labelledby="sidebar-servers" className="flex flex-col gap-2">
        <h2
          id="sidebar-servers"
          className="text-xs font-semibold tracking-wide text-slate uppercase"
        >
          Dpilot servers
        </h2>
        {data === undefined ? (
          <SectionStatus query={targets} />
        ) : data.servers.status === "unavailable" ? (
          <p className="text-sm text-slate">{data.servers.message}</p>
        ) : data.servers.targets.length === 0 ? (
          <p className="text-sm text-slate">No servers yet.</p>
        ) : (
          <TargetTree label="Dpilot servers" targets={data.servers.targets} />
        )}
      </section>

      <section aria-labelledby="sidebar-connections" className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-2">
          <h2
            id="sidebar-connections"
            className="text-xs font-semibold tracking-wide text-slate uppercase"
          >
            Connections
          </h2>
          <Link
            href="/connections/new"
            className="text-sm font-medium underline-offset-4 hover:underline"
          >
            Add connection
          </Link>
        </div>
        {data === undefined ? (
          <SectionStatus query={targets} />
        ) : data.connections.length === 0 ? (
          <p className="text-sm text-slate">No saved connections.</p>
        ) : (
          <TargetTree label="Connections" targets={data.connections} readOnlyAware />
        )}
      </section>
    </nav>
  );
}

function SectionStatus({ query }: { query: LevelQuery }) {
  const error = errorText(query.error);
  if (error === null) return <p className="text-sm text-slate">Loading…</p>;
  return (
    <p role="alert" className="text-sm">
      <span className="text-down">{error}</span>{" "}
      <button type="button" onClick={() => void query.refetch()} className="underline">
        Try again
      </button>
    </p>
  );
}

function TargetTree({
  label,
  targets,
  readOnlyAware = false,
}: {
  label: string;
  targets: readonly TargetSummary[];
  /** Saved connections can be read-only; the list that says so is fetched only for them. */
  readOnlyAware?: boolean;
}) {
  const connections = useConnections(readOnlyAware);
  const readOnlyIds = new Set(
    (connections.data ?? []).filter((saved) => saved.readOnly).map((saved) => `c.${saved.id}`),
  );
  return (
    <Tree label={label}>
      {targets.map((target, index) => (
        <TargetNode
          key={target.id}
          target={target}
          first={index === 0}
          readOnly={readOnlyIds.has(target.id)}
        />
      ))}
    </Tree>
  );
}

function TargetNode({
  target,
  first,
  readOnly,
}: {
  target: TargetSummary;
  first: boolean;
  readOnly: boolean;
}) {
  const id = nodeId([target.id]);
  const engineLabel = getEngine(target.engine).label;
  const dialect = dialectOf(target.engine);
  return (
    <TreeNode
      id={id}
      first={first}
      label={target.label}
      href={targetHref(target.id)}
      expandable={target.available}
      hint={
        target.available ? (readOnly ? `${engineLabel} · Read-only` : engineLabel) : target.reason
      }
      menu={
        target.available && !readOnly
          ? {
              subject: target.label,
              items: [
                {
                  label: "New database",
                  render: (close) => (
                    <NewDatabase target={target.id} dialect={dialect} onClose={close} />
                  ),
                },
              ],
            }
          : undefined
      }
    >
      <Databases target={target.id} engine={target.engine} readOnly={readOnly} />
    </TreeNode>
  );
}

/** Reads the character sets through any open database, since the options are per database. */
function NewDatabase(props: { target: string; dialect: Dialect; onClose: () => void }) {
  const databases = useDatabases(props.target, true);
  const via = databases.data?.find((db) => db.browsable)?.name;
  if (via === undefined) {
    return (
      <Modal title="New database" onClose={props.onClose}>
        {(close) => (
          <>
            {databases.isPending ? (
              <p role="status" className="mt-3 text-slate">
                Loading the server's options…
              </p>
            ) : (
              <p role="alert" className="mt-3 border-l-2 border-down pl-4">
                {errorText(databases.error) ??
                  "No database on this server can be opened to read its options."}
              </p>
            )}
            <div className="mt-6 flex justify-end">
              <button type="button" onClick={close} className={buttonClass.secondary}>
                Cancel
              </button>
            </div>
          </>
        )}
      </Modal>
    );
  }
  return (
    <DatabaseOpFlow
      target={props.target}
      dialect={props.dialect}
      db={via}
      action="create"
      onClose={props.onClose}
    />
  );
}

function GoTo({ href, onDone }: { href: string; onDone: () => void }) {
  const [, navigate] = useLocation();
  useEffect(() => {
    navigate(href);
    onDone();
  }, [href, navigate, onDone]);
  return null;
}

function Databases({
  target,
  engine,
  readOnly,
}: {
  target: string;
  engine: EngineId;
  readOnly: boolean;
}) {
  const query = useDatabases(target, true);
  return (
    <Level query={query} data={query.data}>
      {(databases) => {
        const user = databases.filter((db) => !db.system);
        const system = databases.filter((db) => db.system);
        return (
          <>
            {user.length === 0 && <TreeEmpty>No databases yet.</TreeEmpty>}
            {user.map((db) => (
              <DatabaseNode
                key={db.name}
                target={target}
                engine={engine}
                db={db}
                readOnly={readOnly}
              />
            ))}
            {system.length > 0 && (
              <TreeNode id={nodeId([target, "system"])} label="System databases" expandable>
                {system.map((db) => (
                  <DatabaseNode key={db.name} target={target} engine={engine} db={db} readOnly />
                ))}
              </TreeNode>
            )}
          </>
        );
      }}
    </Level>
  );
}

const NEW_LABELS: Record<NewDefinitionKind, string> = {
  view: "New view",
  procedure: "New procedure",
  function: "New function",
};

/** "New view", "New procedure" and "New function", each opening the editor with a template. */
function newDefinitionItems(
  target: string,
  db: string,
  schema: string | null,
  kinds: readonly NewDefinitionKind[],
): RowMenuItem[] {
  return kinds.map((kind) => ({
    label: NEW_LABELS[kind],
    render: (close) => <GoTo href={newDefinitionHref(target, db, schema, kind)} onDone={close} />,
  }));
}

/** "Diagram" and "Print schema": read-only, so they're offered on read-only connections too. */
function documentItems(target: string, db: string, schema: string | null): RowMenuItem[] {
  return [
    {
      label: "Diagram",
      render: (close) => <GoTo href={erdHref(target, db, schema)} onDone={close} />,
    },
    {
      label: "Print schema",
      render: (close) => <GoTo href={printHref(target, db, schema)} onDone={close} />,
    },
  ];
}

/** MySQL's diagram and print are per database; PostgreSQL's are per schema, in its menu. */
function databaseMenu(
  target: string,
  engine: EngineId,
  db: string,
  kinds: readonly NewDefinitionKind[],
  editable: boolean,
): { subject: string; items: RowMenuItem[] } | undefined {
  const dialect = dialectOf(engine);
  const flow = (action: DatabaseAction) => (close: () => void) => (
    <DatabaseOpFlow target={target} dialect={dialect} db={db} action={action} onClose={close} />
  );
  const items: RowMenuItem[] = [];
  if (dialect === "mysql") items.push(...documentItems(target, db, null));
  if (!editable) return items.length === 0 ? undefined : { subject: db, items };
  if (dialect === "mysql") {
    items.push({
      label: "New table",
      render: (close) => <GoTo href={newTableHref(target, db, null)} onDone={close} />,
    });
    items.push(...newDefinitionItems(target, db, null, kinds));
    items.push({ label: "Change character set…", render: flow("alter") });
  } else {
    items.push({
      label: "New schema",
      render: (close) => (
        <SchemaOpFlow target={target} db={db} schema="" action="create" onClose={close} />
      ),
    });
    // With no schema chosen, the editor's template uses the default schema, public.
    items.push(...newDefinitionItems(target, db, null, kinds));
    items.push({ label: "Rename…", render: flow("rename") });
  }
  items.push({ label: "Drop database…", danger: true, render: flow("drop") });
  return { subject: db, items };
}

function DatabaseNode({
  target,
  engine,
  db,
  readOnly,
}: {
  target: string;
  engine: EngineId;
  db: DatabaseEntry;
  readOnly: boolean;
}) {
  const editable = db.browsable && !readOnly;
  // PostgreSQL has procedures from 11, so the menus wait for the server's version.
  const info = useServerInfo(target, editable && engine === "postgres");
  const kinds = newDefinitionKinds(engine, info.data?.version);
  return (
    <TreeNode
      id={nodeId([target, "db", db.name])}
      label={db.name}
      href={db.browsable ? databaseHref(target, db.name) : undefined}
      expandable={db.browsable}
      hint={db.browsable ? undefined : "Can't open"}
      menu={db.browsable ? databaseMenu(target, engine, db.name, kinds, editable) : undefined}
    >
      <TreeNode
        id={nodeId([target, "db", db.name, "query"])}
        label="SQL editor"
        href={editorHref(target, db.name)}
        expandable={false}
      />
      {engine === "postgres" ? (
        <Schemas target={target} db={db.name} kinds={kinds} readOnly={readOnly} />
      ) : (
        <Objects target={target} engine={engine} db={db.name} schema={null} readOnly={readOnly} />
      )}
    </TreeNode>
  );
}

function Schemas({
  target,
  db,
  kinds,
  readOnly,
}: {
  target: string;
  db: string;
  kinds: readonly NewDefinitionKind[];
  readOnly: boolean;
}) {
  const query = useSchemas(target, db, true);
  return (
    <Level query={query} data={query.data}>
      {(schemas) =>
        schemas.length === 0 ? (
          <TreeEmpty>No schemas.</TreeEmpty>
        ) : (
          schemas.map((schema) => (
            <TreeNode
              key={schema.name}
              id={nodeId([target, "db", db, "schema", schema.name])}
              label={schema.name}
              expandable
              menu={schemaMenu(target, db, schema.name, kinds, readOnly)}
            >
              <Objects
                target={target}
                engine="postgres"
                db={db}
                schema={schema.name}
                readOnly={readOnly}
              />
            </TreeNode>
          ))
        )
      }
    </Level>
  );
}

function schemaMenu(
  target: string,
  db: string,
  schema: string,
  kinds: readonly NewDefinitionKind[],
  readOnly: boolean,
): { subject: string; items: RowMenuItem[] } {
  const flow = (action: SchemaAction) => (close: () => void) => (
    <SchemaOpFlow target={target} db={db} schema={schema} action={action} onClose={close} />
  );
  const documents = documentItems(target, db, schema);
  if (readOnly) return { subject: schema, items: documents };
  return {
    subject: schema,
    items: [
      ...documents,
      {
        label: "New table",
        render: (close: () => void) => (
          <GoTo href={newTableHref(target, db, schema)} onDone={close} />
        ),
      },
      ...newDefinitionItems(target, db, schema, kinds),
      { label: "Rename…", render: flow("rename") },
      { label: "Drop schema…", danger: true, render: flow("drop") },
    ],
  };
}

function tableMenu(target: string, db: string, schema: string | null, table: string) {
  const ref = { schema, table };
  const flow = (action: TableAction) => (close: () => void) => (
    <TableOpFlow target={target} db={db} tableRef={ref} action={action} onClose={close} />
  );
  return {
    subject: table,
    items: [
      {
        label: "New table",
        render: (close: () => void) => (
          <GoTo href={newTableHref(target, db, schema)} onDone={close} />
        ),
      },
      { label: "Rename…", render: flow("rename") },
      { label: "Truncate…", danger: true, render: flow("truncate") },
      { label: "Drop…", danger: true, render: flow("drop") },
    ],
  };
}

/**
 * Edit and Drop… for a view or routine in the tree. None for tables, which have their own, or for
 * trigger functions, which belong to their triggers.
 */
function definitionMenu(
  engine: EngineId,
  place: { target: string; db: string; schema: string | null },
  group: ObjectGroupKey,
  entry: ObjectEntry,
): { subject: string; items: RowMenuItem[] } | undefined {
  if (group === "tables" || entry.trigger) return undefined;
  const kind =
    group === "views"
      ? entry.materialized
        ? "materialized_view"
        : "view"
      : group === "procedures"
        ? "procedure"
        : "function";
  const object: DefinitionObject = { ...place, kind, name: entry.name, args: entry.args };
  const { target, db, schema } = place;
  return {
    subject: entry.label,
    items: [
      {
        label: "Edit",
        render: (close) => (
          <GoTo
            href={editDefinitionHref(target, db, schema, kind, entry.name, entry.args)}
            onDone={close}
          />
        ),
      },
      {
        label: "Drop…",
        danger: true,
        render: (close) => (
          <DropDefinitionFlow object={object} engine={engine} version={null} onClose={close} />
        ),
      },
    ],
  };
}

function Objects({
  target,
  engine,
  db,
  schema,
  readOnly,
}: {
  target: string;
  engine: EngineId;
  db: string;
  schema: string | null;
  readOnly: boolean;
}) {
  const query = useObjects(target, db, schema, true);
  const base = [target, "db", db, ...(schema === null ? [] : ["schema", schema])];
  return (
    <Level query={query} data={query.data}>
      {(groups) => {
        const kinds = OBJECT_GROUPS.filter((kind) => groups[kind.key].length > 0);
        if (kinds.length === 0) return <TreeEmpty>Empty.</TreeEmpty>;
        return kinds.map((kind) => (
          <TreeNode
            key={kind.key}
            id={nodeId([...base, kind.key])}
            label={kind.label}
            hint={groups[kind.key].length}
            expandable
          >
            {objectEntries(groups, kind.key, { target, db, schema }).map((entry) => (
              <TreeNode
                key={entry.key}
                id={nodeId([...base, kind.key, entry.key])}
                label={entry.label}
                hint={entry.materialized ? "materialized" : undefined}
                href={entry.href}
                expandable={false}
                menu={
                  readOnly
                    ? undefined
                    : kind.key === "tables"
                      ? tableMenu(target, db, schema, entry.name)
                      : definitionMenu(engine, { target, db, schema }, kind.key, entry)
                }
              />
            ))}
          </TreeNode>
        ));
      }}
    </Level>
  );
}
