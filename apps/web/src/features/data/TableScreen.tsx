import {
  dialectOf,
  type EditValue,
  type Filter,
  getEngine,
  type RowsQuery,
  type Sort,
} from "@dpilot/shared";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { ApiError } from "../../api/client.ts";
import { useIsReadOnlyTarget } from "../../api/connections.ts";
import { useRowCount, useRows, useTableMeta, useUpdateRow } from "../../api/data.ts";
import { useSchemaOptions } from "../../api/schema.ts";
import { buttonClass } from "../../ui/button.ts";
import { inputClass } from "../../ui/form.tsx";
import { databaseHref, parseTableTab, viewHref } from "../explorer/paths.ts";
import { ErrorLine, useTarget } from "../explorer/ServerOverview.tsx";
import { DdlTab } from "../schema/DdlTab.tsx";
import { DraftBar } from "../schema/DraftBar.tsx";
import { ForeignKeysTab } from "../schema/ForeignKeysTab.tsx";
import { IndexesTab } from "../schema/IndexesTab.tsx";
import { StructureTab } from "../schema/StructureTab.tsx";
import { TableActions } from "../schema/TableActions.tsx";
import { PANEL_ID, TableTabs, tabId } from "../schema/TableTabs.tsx";
import { TriggersTab } from "../schema/TriggersTab.tsx";
import { useTableDesigner } from "../schema/use-table-designer.ts";
import { AggregateBar } from "./AggregateBar.tsx";
import { BlobCell } from "./BlobCell.tsx";
import { ValuePanel } from "./CellView.tsx";
import { type ActiveCell, DataGrid, type GridEditing } from "./DataGrid.tsx";
import { DeleteRowsDialog } from "./DeleteRowsDialog.tsx";
import {
  countChanges,
  describeEditError,
  describeKey,
  discard,
  failRow,
  type PendingEdits,
  rowId,
  setCell,
  toUpdates,
} from "./edit-model.ts";
import { FilterBar } from "./FilterBar.tsx";
import { pageLabel, toggleSort } from "./grid-model.ts";
import { InsertRowForm } from "./RowEditor.tsx";

interface TableScreenProps {
  target: string;
  db: string;
  schema: string | null;
  table: string;
  /** Shown inside the view screen's Data tab, which has its own header. */
  embedded?: boolean;
}

const PAGE_SIZES = [50, 100, 200, 500] as const;
const SEARCH_DELAY_MS = 300;

function useDebounced<T>(value: T, delayMs: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return settled;
}

export function TableScreen({ target, db, schema, table, embedded = false }: TableScreenProps) {
  const state = useTarget(target);
  const summary = state.status === "found" ? state.summary : undefined;
  const ref = useMemo(() => ({ schema, table }), [schema, table]);
  const meta = useTableMeta(target, db, ref);
  const requestedTab = parseTableTab(useSearch());
  const showTabs = meta.data?.kind === "table";
  const tab = showTabs ? requestedTab : "data";
  const dialect = summary === undefined ? null : dialectOf(summary.engine);
  const designer = useTableDesigner(target, db, ref, showTabs);
  const readOnly = useIsReadOnlyTarget(target);
  const features = useSchemaOptions(target, db, showTabs).data?.features ?? null;
  const [sort, setSort] = useState<Sort[]>([]);
  const [filters, setFilters] = useState<Filter[]>([]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [limit, setLimit] = useState<number>(100);
  const [offset, setOffset] = useState(0);
  const [active, setActive] = useState<ActiveCell | null>(null);
  const [, navigate] = useLocation();
  const searchId = useId();
  const sizeId = useId();
  const gridArea = useRef<HTMLDivElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);

  const [pending, setPending] = useState<PendingEdits>(new Map());
  const [editCell, setEditCell] = useState<ActiveCell | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [saving, setSaving] = useState(false);
  const update = useUpdateRow(target, db);

  // Views have their own screen; an old table link to one moves there.
  const isView = meta.data?.kind === "view";
  useEffect(() => {
    if (isView && !embedded) navigate(viewHref(target, db, schema, table), { replace: true });
  }, [isView, embedded, navigate, target, db, schema, table]);

  const settled = useDebounced(searchText.trim(), SEARCH_DELAY_MS);
  const search = settled === "" ? null : settled;
  // Not for a view about to move to its own screen, so its rows aren't fetched twice.
  const ready = meta.data !== undefined && (embedded || !isView);

  // Any change to what is being asked for starts again from the first page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: resets when these inputs change
  useEffect(() => {
    setOffset(0);
  }, [sort, filters, search, limit]);

  // Which rows are shown changed, so the active, edited and selected cells no longer apply.
  // biome-ignore lint/correctness/useExhaustiveDependencies: resets when these inputs change
  useEffect(() => {
    setActive(null);
    setEditCell(null);
    setSelected(new Set());
  }, [sort, filters, search, limit, offset]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: unsaved edits belong to one table
  useEffect(() => {
    setPending(new Map());
    setAdding(false);
  }, [target, db, schema, table]);

  const panelOpen = active !== null;
  // Esc closes the value panel from the grid or from inside the panel itself.
  // biome-ignore lint/correctness/useExhaustiveDependencies: closePanel only uses setters and refs
  useEffect(() => {
    if (!panelOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        !(event.target instanceof Node && gridArea.current?.contains(event.target))
      )
        return;
      event.preventDefault();
      closePanel();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [panelOpen]);

  function focusGrid() {
    gridArea.current?.querySelector<HTMLElement>('[role="grid"]')?.focus();
  }

  function closePanel() {
    setActive(null);
    focusGrid();
  }
  const query: RowsQuery = { ref, filters, search, sort, offset, limit };
  const rows = useRows(target, db, query, ready);
  const count = useRowCount(target, db, { ref, filters, search }, ready);
  const total = count.data?.count ?? null;

  const columns = meta.data?.columns ?? [];
  const pageRows = rows.data?.rows ?? [];
  const pageKeys = rows.data?.keys ?? null;
  const editable = meta.data?.editable === true;
  const notEditableReason = meta.data?.readOnlyReason ?? "This table can't be edited.";
  const changes = countChanges(pending);
  const failed = [...pending.values()].filter((row) => row.error !== null);
  const selectedKeys = (pageKeys ?? []).filter((key) => selected.has(rowId(key)));

  function commitCell(cell: ActiveCell, value: EditValue) {
    const key = pageKeys?.[cell.row];
    const column = columns[cell.col];
    if (key === undefined || column === undefined) return;
    const original = pageRows[cell.row]?.[cell.col] ?? null;
    setPending((current) => setCell(current, key, column.name, value, original));
    setEditCell(null);
    focusGrid();
  }

  async function saveAll() {
    setSaving(true);
    let next = pending;
    for (const request of toUpdates(pending, ref)) {
      try {
        await update.mutateAsync(request);
        next = discard(next, request.key);
      } catch (error) {
        const reason =
          error instanceof ApiError ? describeEditError(error) : "Dpilot couldn't save this row.";
        next = failRow(next, request.key, reason);
      }
      setPending(next);
    }
    setSaving(false);
    focusGrid();
  }

  const editing: GridEditing | undefined =
    editable && pageKeys !== null
      ? {
          keys: pageKeys,
          pending,
          editCell,
          selected,
          onToggleRow: (id, on) =>
            setSelected((current) => {
              const next = new Set(current);
              if (on) next.add(id);
              else next.delete(id);
              return next;
            }),
          onToggleAll: (on) => setSelected(new Set(on ? pageKeys.map(rowId) : [])),
          onStartEdit: (cell) => {
            setActive(cell);
            setEditCell(cell);
          },
          onCommit: commitCell,
          onCancel: () => {
            setEditCell(null);
            focusGrid();
          },
        }
      : undefined;
  const lastPage = total === null ? pageRows.length < limit : offset + pageRows.length >= total;
  const kind = meta.data?.kind === "view" ? "View" : "Table";
  const where = schema === null ? db : `${db} · ${schema}`;
  const server =
    summary === undefined ? "" : ` · ${getEngine(summary.engine).label} on ${summary.label}`;
  const activeColumn = active === null ? undefined : columns[active.col];
  const activeValue = active === null ? undefined : pageRows[active.row]?.[active.col];
  const narrowed = filters.length > 0 || search !== null;

  function clearNarrowing() {
    setFilters([]);
    setSearchText("");
  }

  return (
    <div className="flex flex-col gap-5">
      {!embedded && (
        <header>
          <Link href={databaseHref(target, db)} className={buttonClass.quiet}>
            Back to {db}
          </Link>
          <h1 className="mt-3 font-mono text-2xl font-semibold tracking-tight break-all">
            {table}
          </h1>
          <p className="mt-1 text-slate">{`${kind} in ${where}${server}`}</p>
        </header>
      )}

      {meta.data?.readOnlyReason !== null && meta.data?.readOnlyReason !== undefined && (
        <p role="status" className="border-l-2 border-flag pl-4">
          <span className="font-medium">Read-only.</span> {meta.data.readOnlyReason}
        </p>
      )}

      {showTabs && !readOnly && (
        <TableActions target={target} db={db} tableRef={ref} onApplied={designer.discard} />
      )}
      {showTabs && !readOnly && (
        <DraftBar designer={designer} target={target} db={db} features={features} />
      )}
      {showTabs && <TableTabs target={target} db={db} schema={schema} table={table} active={tab} />}
      <div
        {...(showTabs
          ? { role: "tabpanel", id: PANEL_ID, "aria-labelledby": tabId(tab) }
          : undefined)}
        className="flex flex-col gap-5"
      >
        {showTabs && tab === "structure" && dialect !== null ? (
          <StructureTab
            designer={designer}
            target={target}
            db={db}
            dialect={dialect}
            readOnly={readOnly}
          />
        ) : showTabs && tab === "indexes" && dialect !== null ? (
          <IndexesTab
            designer={designer}
            target={target}
            db={db}
            dialect={dialect}
            readOnly={readOnly}
          />
        ) : showTabs && tab === "foreign-keys" && dialect !== null ? (
          <ForeignKeysTab
            designer={designer}
            target={target}
            db={db}
            dialect={dialect}
            readOnly={readOnly}
          />
        ) : showTabs && tab === "triggers" && dialect !== null ? (
          <TriggersTab
            designer={designer}
            target={target}
            db={db}
            dialect={dialect}
            readOnly={readOnly}
          />
        ) : showTabs && tab === "ddl" ? (
          <DdlTab target={target} db={db} tableRef={ref} />
        ) : meta.data === undefined ? (
          meta.isPending ? (
            <p className="text-slate">Loading…</p>
          ) : (
            <ErrorLine error={meta.error} onRetry={() => void meta.refetch()} />
          )
        ) : (
          <>
            <div className="flex flex-wrap items-end gap-x-4 gap-y-3 lg:flex-nowrap">
              <div className="flex min-w-48 flex-1 flex-col gap-1 sm:max-w-sm">
                <label htmlFor={searchId} className="text-sm font-medium">
                  Search
                </label>
                <input
                  id={searchId}
                  type="search"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  maxLength={200}
                  spellCheck={false}
                  placeholder="Search text columns"
                  className={`${inputClass} py-1.5`}
                />
              </div>
              <button
                type="button"
                aria-expanded={filtersOpen}
                onClick={() => setFiltersOpen((v) => !v)}
                className={`${buttonClass.secondary} py-1.5`}
              >
                {filters.length > 0 ? `Filter (${filters.length})` : "Filter"}
              </button>
              <div className="flex flex-col gap-1">
                <label htmlFor={sizeId} className="text-sm font-medium">
                  Rows per page
                </label>
                <select
                  id={sizeId}
                  value={limit}
                  onChange={(e) => setLimit(Number(e.target.value))}
                  className={`${inputClass} w-auto! py-1.5`}
                >
                  {PAGE_SIZES.map((size) => (
                    <option key={size} value={size}>
                      {size}
                    </option>
                  ))}
                </select>
              </div>
              <nav aria-label="Pages" className="flex shrink-0 items-center gap-3 sm:ml-auto">
                <p aria-live="polite" className="font-mono text-sm">
                  {pageLabel(offset, total, pageRows.length)}
                </p>
                <button
                  type="button"
                  disabled={offset === 0}
                  onClick={() => setOffset(Math.max(0, offset - limit))}
                  className={`${buttonClass.secondary} py-1.5`}
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={lastPage}
                  onClick={() => setOffset(offset + limit)}
                  className={`${buttonClass.secondary} py-1.5`}
                >
                  Next
                </button>
              </nav>
            </div>

            <div hidden={!filtersOpen}>
              <FilterBar columns={columns} onApply={setFilters} />
            </div>

            <div
              role="toolbar"
              aria-label="Edit rows"
              className="flex flex-wrap items-center gap-3"
            >
              <button
                ref={addButton}
                type="button"
                disabled={!editable}
                title={editable ? undefined : notEditableReason}
                aria-expanded={adding}
                onClick={() => setAdding(true)}
                className={`${buttonClass.secondary} py-1.5`}
              >
                Add row
              </button>
              <button
                type="button"
                disabled={!editable || selectedKeys.length === 0}
                title={editable ? undefined : notEditableReason}
                onClick={() => setDeleting(true)}
                className={`${buttonClass.secondary} py-1.5`}
              >
                {selectedKeys.length > 0 ? `Delete rows (${selectedKeys.length})` : "Delete rows"}
              </button>
              {changes > 0 && (
                <>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void saveAll()}
                    className={`${buttonClass.primary} py-1.5`}
                  >
                    {saving ? "Saving…" : `Save ${changes} ${changes === 1 ? "change" : "changes"}`}
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => {
                      setPending(discard(pending));
                      focusGrid();
                    }}
                    className={`${buttonClass.secondary} py-1.5`}
                  >
                    Discard
                  </button>
                </>
              )}
              {editable && (
                <p className="text-sm text-slate">Enter or double-click a cell to edit it.</p>
              )}
            </div>

            {failed.length > 0 && (
              <ul role="alert" className="flex flex-col gap-2">
                {failed.map((row) => (
                  <li key={rowId(row.key)} className="border-l-2 border-down pl-4">
                    <span className="font-mono text-sm">{describeKey(row.key)}</span>
                    {" — "}
                    {row.error}
                  </li>
                ))}
              </ul>
            )}

            {adding && meta.data !== undefined && editable && (
              <InsertRowForm
                target={target}
                db={db}
                meta={meta.data}
                tableRef={ref}
                onClose={() => {
                  setAdding(false);
                  addButton.current?.focus();
                }}
              />
            )}

            <DeleteRowsDialog
              open={deleting}
              target={target}
              db={db}
              tableRef={ref}
              keys={selectedKeys}
              onClose={(deleted) => {
                setDeleting(false);
                if (deleted) {
                  setSelected(new Set());
                  setPending((current) =>
                    selectedKeys.reduce((rest, key) => discard(rest, key), current),
                  );
                }
                focusGrid();
              }}
            />

            {rows.data === undefined ? (
              rows.isPending ? (
                <p className="text-slate">Loading rows…</p>
              ) : (
                <ErrorLine error={rows.error} onRetry={() => void rows.refetch()} />
              )
            ) : (
              <>
                {rows.isError && (
                  <ErrorLine error={rows.error} onRetry={() => void rows.refetch()} />
                )}
                {pageRows.length === 0 ? (
                  <EmptyRows narrowed={narrowed} offset={offset} onClear={clearNarrowing} />
                ) : (
                  <div ref={gridArea} className="flex flex-col gap-4 lg:flex-row lg:items-start">
                    <div className="min-w-0 flex-1">
                      <DataGrid
                        columns={columns}
                        primaryKey={meta.data.primaryKey}
                        rows={pageRows}
                        firstRow={offset + 1}
                        sort={sort}
                        onSort={(column, additive) => setSort(toggleSort(sort, column, additive))}
                        active={active}
                        onActiveChange={(cell) => {
                          setActive(cell);
                          setEditCell(null);
                        }}
                        editing={editing}
                        label={`Rows of ${table}`}
                        busy={rows.isFetching}
                      />
                    </div>
                    {activeColumn !== undefined && activeValue !== undefined && active !== null && (
                      <aside
                        className={
                          "border border-rule bg-white/50 p-4 lg:sticky lg:top-8 lg:w-96 lg:shrink-0"
                        }
                      >
                        <ValuePanel
                          column={activeColumn}
                          value={activeValue}
                          onClose={closePanel}
                          actions={
                            activeColumn.kind === "binary" ? (
                              <BlobCell
                                key={`${active.row}-${active.col}-${offset}`}
                                target={target}
                                db={db}
                                tableRef={ref}
                                column={activeColumn.name}
                                rowKey={pageKeys?.[active.row] ?? null}
                                isNull={activeValue === null}
                                editable={editable}
                                reason={meta.data.readOnlyReason}
                              />
                            ) : undefined
                          }
                        />
                      </aside>
                    )}
                  </div>
                )}
                <AggregateBar
                  target={target}
                  db={db}
                  refTable={ref}
                  columns={columns}
                  filters={filters}
                  search={search}
                />
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function EmptyRows(props: { narrowed: boolean; offset: number; onClear: () => void }) {
  if (props.narrowed) {
    return (
      <p className="border border-dashed border-rule p-6">
        No rows match.{" "}
        <button type="button" onClick={props.onClear} className="underline underline-offset-2">
          Clear filters and search
        </button>
      </p>
    );
  }
  return (
    <p className="border border-dashed border-rule p-6 text-slate">
      {props.offset > 0 ? "No rows on this page." : "This table has no rows."}
    </p>
  );
}
