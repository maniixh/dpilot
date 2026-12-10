import type { DatabaseOp, Dialect, SchemaOp } from "@dpilot/shared";
import { useId, useState } from "react";
import { useLocation } from "wouter";
import { useDatabaseOp, useSchemaOp, useSchemaOptions } from "../../api/schema.ts";
import { inputClass } from "../../ui/form.tsx";
import { databaseHref, parseExplorerPath } from "../explorer/paths.ts";
import { leaveWithoutAsking } from "./LeaveGuard.tsx";
import { useOpenInEditor } from "./open-in-editor.ts";
import { type CreateDatabaseForm, createDatabaseOp, schemaOpRedirect } from "./ops-model.ts";
import { DropDialog, NameField, PromptDialog, RenameDialog } from "./PromptDialogs.tsx";
import { ReviewFlow } from "./ReviewFlow.tsx";

export type DatabaseAction = "create" | "drop" | "rename" | "alter";

interface DatabaseFlowProps {
  target: string;
  dialect: Dialect;
  /** The database the dialog is opened from; options are read through it. */
  db: string;
  action: DatabaseAction;
  onClose: () => void;
}

/** Create, drop, rename or alter a database: ask what's needed, preview, then apply. */
export function DatabaseOpFlow({ target, dialect, db, action, onClose }: DatabaseFlowProps) {
  const [op, setOp] = useState<DatabaseOp | null>(null);
  const [, navigate] = useLocation();
  const ops = useDatabaseOp(target);
  const openInEditor = useOpenInEditor(target, null);

  if (op !== null) {
    return (
      <ReviewFlow
        load={() => ops.preview.mutateAsync({ op })}
        run={(confirmed) => ops.apply.mutateAsync({ op, confirmed })}
        onOpenInEditor={openInEditor}
        onCancel={onClose}
        onDone={() => {
          onClose();
          if (op.kind === "rename") navigate(databaseHref(target, op.to));
          else if (op.kind === "drop" && op.name === db) navigate(`/c/${target}`);
        }}
      />
    );
  }
  switch (action) {
    case "create":
    case "alter":
      return (
        <DatabaseForm
          target={target}
          dialect={dialect}
          db={db}
          alter={action === "alter"}
          onSubmit={setOp}
          onCancel={onClose}
        />
      );
    case "rename":
      return (
        <RenameDialog
          title={`Rename ${db}`}
          current={db}
          onCancel={onClose}
          onSubmit={(to) => setOp({ kind: "rename", name: db, to })}
        />
      );
    case "drop":
      return <DropDatabase target={target} db={db} onSubmit={setOp} onCancel={onClose} />;
  }
}

function Select(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  choices: readonly { value: string; label: string }[];
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-semibold">
        {props.label}
      </label>
      <select
        id={id}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
        className={inputClass}
      >
        {props.choices.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function DatabaseForm(props: {
  target: string;
  dialect: Dialect;
  db: string;
  alter: boolean;
  onSubmit: (op: DatabaseOp) => void;
  onCancel: () => void;
}) {
  const { dialect, alter } = props;
  const options = useSchemaOptions(props.target, props.db);
  const [form, setForm] = useState<CreateDatabaseForm>({
    name: alter ? props.db : "",
    charset: "",
    collation: "",
    encoding: "",
    locale: "",
  });
  const set = (patch: Partial<CreateDatabaseForm>) => setForm((f) => ({ ...f, ...patch }));
  const mysql = dialect === "mysql";
  const charsets = options.data?.charsets ?? [];
  const collations = (options.data?.collations ?? []).filter(
    (collation) => form.charset === "" || collation.charset === form.charset,
  );
  const title = alter ? `Change ${props.db}` : "New database";

  return (
    <PromptDialog
      title={title}
      onCancel={props.onCancel}
      submitLabel="Preview"
      canSubmit={form.name.trim() !== "" && options.data !== undefined}
      onSubmit={() =>
        props.onSubmit(
          alter
            ? {
                kind: "alter",
                name: props.db,
                charset: form.charset || null,
                collation: form.collation || null,
              }
            : createDatabaseOp(dialect, form),
        )
      }
    >
      {!alter && <NameField label="Name" value={form.name} onChange={(name) => set({ name })} />}
      {options.isPending && <p className="text-slate">Loading the character sets…</p>}
      {options.isError && <p className="text-down">Dpilot couldn't load the character sets.</p>}
      {mysql ? (
        <>
          <Select
            label="Character set"
            value={form.charset}
            onChange={(charset) => set({ charset, collation: "" })}
            choices={[
              { value: "", label: "Server default" },
              ...charsets.map((c) => ({ value: c.name, label: c.name })),
            ]}
          />
          <Select
            label="Collation"
            value={form.collation}
            onChange={(collation) => set({ collation })}
            choices={[
              { value: "", label: "Default for the character set" },
              ...collations.map((c) => ({ value: c.name, label: c.name })),
            ]}
          />
          {alter && (
            <p className="text-sm text-slate">
              This changes the default for new tables only. Existing tables keep theirs.
            </p>
          )}
        </>
      ) : (
        <>
          <Select
            label="Encoding"
            value={form.encoding}
            onChange={(encoding) => set({ encoding })}
            choices={[
              { value: "", label: "Server default" },
              ...charsets.map((c) => ({ value: c.name, label: c.name })),
            ]}
          />
          <NameField
            label="Locale"
            value={form.locale}
            autoFocus={false}
            onChange={(locale) => set({ locale })}
            hint="For example en_US.UTF-8. Blank uses the server's."
          />
        </>
      )}
    </PromptDialog>
  );
}

function DropDatabase(props: {
  target: string;
  db: string;
  onSubmit: (op: DatabaseOp) => void;
  onCancel: () => void;
}) {
  const options = useSchemaOptions(props.target, props.db);
  const [force, setForce] = useState(false);
  const canForce = options.data?.features.dropDatabaseForce === true;
  return (
    <DropDialog
      title={`Drop ${props.db}`}
      name={props.db}
      consequence="Dropping deletes the whole database: every table and row in it. It can't be undone."
      extra={
        canForce && (
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={force}
              onChange={(event) => setForce(event.target.checked)}
            />
            Disconnect other sessions first
          </label>
        )
      }
      onCancel={props.onCancel}
      onSubmit={() =>
        props.onSubmit({ kind: "drop", name: props.db, confirmName: props.db, force })
      }
    />
  );
}

export type SchemaAction = "create" | "rename" | "drop";

/** Create, rename or drop a Postgres schema. `schema` is the one acted on; unused for create. */
export function SchemaOpFlow(props: {
  target: string;
  db: string;
  schema: string;
  action: SchemaAction;
  onClose: () => void;
}) {
  const { target, db, schema, action, onClose } = props;
  const [op, setOp] = useState<SchemaOp | null>(null);
  const [name, setName] = useState("");
  const [, navigate] = useLocation();
  const ops = useSchemaOp(target, db);
  const openInEditor = useOpenInEditor(target, db);

  if (op !== null) {
    return (
      <ReviewFlow
        load={() => ops.preview.mutateAsync({ op })}
        run={(confirmed) => ops.apply.mutateAsync({ op, confirmed })}
        onOpenInEditor={openInEditor}
        onCancel={onClose}
        onDone={() => {
          onClose();
          const here = window.location;
          // The search carries a routine's `?args=`, which the redirect keeps.
          const path = parseExplorerPath(here.pathname + here.search);
          const to = schemaOpRedirect(path, here.search, op, { target, db });
          if (to !== null) leaveWithoutAsking(() => navigate(to, { replace: true }));
        }}
      />
    );
  }
  if (action === "create") {
    return (
      <PromptDialog
        title="New schema"
        onCancel={onClose}
        submitLabel="Preview"
        canSubmit={name.trim() !== ""}
        onSubmit={() => setOp({ kind: "create", name: name.trim() })}
      >
        <NameField label="Name" value={name} onChange={setName} />
      </PromptDialog>
    );
  }
  if (action === "rename") {
    return (
      <RenameDialog
        title={`Rename ${schema}`}
        current={schema}
        onCancel={onClose}
        onSubmit={(to) => setOp({ kind: "rename", name: schema, to })}
      />
    );
  }
  return (
    <DropDialog
      title={`Drop ${schema}`}
      name={schema}
      consequence="Dropping removes the schema. It must be empty, or the drop fails. It can't be undone."
      onCancel={onClose}
      onSubmit={() => setOp({ kind: "drop", name: schema, confirmName: schema })}
    />
  );
}
