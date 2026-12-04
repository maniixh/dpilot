# Dpilot

Create and manage local databases with Docker, from one web app.

Dpilot is a single binary. Run it, and it opens a browser tab where you can start database
containers (MySQL, MariaDB, PostgreSQL and more) and work with their schemas and data. See
[docs/PLAN.md](docs/PLAN.md) for the roadmap.

> Status: M0–M4 complete; next up is M5 (relationships & routines). Dpilot manages
> MySQL, MariaDB and PostgreSQL containers, browses and edits their data, runs SQL, and designs
> schemas. Relationships, import/export and admin tools arrive in later milestones.

## What you can do

- Pick an engine and a version (listed from Docker Hub, with a built-in fallback) and create a
  database server. Dpilot downloads the image, creates a data volume and starts the container,
  and shows progress until the server accepts connections.
- Optionally name a first database, which the server creates on first start. Database names use
  lowercase letters, digits and underscores. The engine's own system databases, such as
  `postgres` or `mysql`, are always there too.
- Copy the host, port, user, password, database or a connection URL.
- Start, stop, restart or remove a server. Removing keeps its data volume unless you choose to
  delete it.
- Watch CPU and memory use, and read the latest log lines.
- Download a Docker Compose file that runs the same server without Dpilot.
- Save connections to other MySQL, MariaDB or PostgreSQL servers, with optional TLS (require, or
  verify against a pasted CA certificate). Test a connection before saving it.
- Browse every server in the sidebar: Dpilot servers and saved connections, then databases,
  schemas (PostgreSQL), tables, views, procedures and functions.
- Open a server to see its version, user, uptime, charset and time zone, and search its
  variables. Open a database to see what it contains.
- Browse a table's rows in a virtualised grid with sorting, filters and search. Edit cells, insert
  and delete rows, and see BLOB values safely. Tables without a primary key are read-only.
- Write SQL in the editor, with syntax highlighting and completion from the database's schema.
  Run the statement at the cursor (Ctrl/Cmd+Enter) or everything (Ctrl/Cmd+Shift+Enter), and
  cancel a run with Esc. Each statement gets its own result: rows, an affected count, or the
  error with its position. Results are capped at 10,000 rows, and a run shows at most its first
  50 and last 50 outcomes. Destructive statements ask for confirmation first.
- Keep up to 10 editor tabs, search the query history, save named queries, and run a `.sql` file
  of up to 16 MB.
- Design tables without writing DDL. A table opens with the tabs Data, Structure, Indexes,
  Foreign keys, Triggers and DDL (the table's `CREATE` statement, with a copy button):
  - **Tables:** create a table from "New table" in the sidebar, or rename, truncate and drop one
    from its menu. Set the comment, and on MySQL/MariaDB the storage engine, collation and next
    AUTO_INCREMENT value.
  - **Columns:** add, drop, reorder (MySQL/MariaDB), rename, and change type, nullability and
    default (none, a literal, NULL or an expression). Set comment, collation, generated
    (stored or virtual), and auto-increment (MySQL/MariaDB) or identity (PostgreSQL). Set the
    primary key and table checks.
  - **Indexes:** composite, unique and full-text indexes with per-column order and (MySQL) prefix
    length, and the index method on PostgreSQL.
  - **Foreign keys:** map columns to another table (any schema on PostgreSQL) with ON DELETE and
    ON UPDATE actions. Foreign keys that point at the table are listed below.
  - **Triggers:** create, edit and drop triggers (timing, events, row or statement level, WHEN on
    PostgreSQL, and a body in the SQL editor). The form only offers what the engine accepts.
  - **Databases and schemas:** create and drop databases (and PostgreSQL schemas) from the
    sidebar, with charset or encoding and collation. Dropping asks you to type the name.
- Structure changes are drafted, then previewed: Dpilot shows the exact statements, warns about
  anything destructive (a red Apply button says what is lost), and runs only what it showed. If
  a statement fails, you see which ran, which failed and which didn't, and can open the rest in
  the SQL editor. If someone changes the table while you edit, Dpilot refuses to apply over it
  and offers to reload. Unsaved changes ask before you leave.

A connection marked read-only makes Dpilot refuse statements that change data. This is a guard
rail, not a security boundary. For real protection, connect with a database user that only has
`SELECT` privileges.

### Schema management: limits and caveats

- A read-only connection shows structure but offers no editing, and the server refuses DDL.
- Dpilot only edits what it can restate exactly. Anything it can't, such as spatial or SRID
  columns, a MariaDB `COMPRESSED` column, or a MariaDB column with a named column-level `CHECK`
  (a `MODIFY` would drop it), is shown read-only with the reason. PostgreSQL indexes with
  storage parameters or a non-default collation, partial indexes, checks that are `NO INHERIT` or
  `NOT VALID`, and foreign keys that are deferrable, `MATCH FULL`, `NOT VALID` or have `SET`
  column lists can be dropped but not edited.
- Check constraints need MySQL 8.0.16+ or MariaDB 10.2+; `RENAME COLUMN` needs MariaDB 10.5+;
  virtual generated columns on PostgreSQL need 18+. Unsupported options are disabled with a
  reason.
- Triggers: MySQL/MariaDB triggers fire on exactly one INSERT, UPDATE or DELETE, for each row,
  with no WHEN. MySQL can't change a trigger in place, so an edit is a drop then a create, and the
  preview warns that a failed create leaves the old trigger gone. A PostgreSQL trigger created
  here gets a `plpgsql` function named `dpilot_trg_<hash>` in the table's schema, marked with the
  comment `dpilot:trigger`; dropping the trigger drops that function when nothing else uses it.
  A trigger whose function Dpilot didn't create is read-only and can only be dropped; its
  function is kept. Triggers aren't listed as enabled or disabled.
- Drops never cascade: if something depends on what you drop, the engine's error is shown.
- Not covered: partitioning (partitioned PostgreSQL tables are not designed; the per-partition
  copies of a trigger are hidden), tablespaces, table inheritance, PostgreSQL exclusion
  constraints
  and custom types, moving a table between databases, and undo (the preview is the safety net).
  Use the SQL editor for these.
- Limits: 1,000 columns per table, 64 indexes, foreign keys and checks each, 64 KB per
  expression or trigger body, and identifiers up to 64 characters (MySQL) or 63 bytes
  (PostgreSQL).

Saved connections live in `~/.dpilot/dpilot.db`. Their passwords are encrypted with a key in
`~/.dpilot/key`. Both files are readable by your user only (on Windows, through your user
profile's permissions). If the key is lost, Dpilot keeps the connections but asks for each
password again.

Dpilot names its containers `dpilot-<name>` and volumes `dpilot_<name>_data`, and labels them
`dpilot.managed=true`. It only lists and changes containers with that label.

## Requirements

- [Bun](https://bun.sh) 1.4.4 or later
- Docker Desktop, or Docker Engine on Linux

## Develop

```sh
bun install
bun run dev
```

`bun run dev` starts the API server on port 7311 (restarts on change) and the Vite dev server on
port 5173, and prints a sign-in link. Open that link. In dev mode the token is stored in
`apps/server/.dev-token`, so the link keeps working across server restarts. Press Ctrl+C to stop
both servers.

| Command                                                                     | What it does                                                            |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `bun test`                                                                  | Run all tests                                                           |
| `DPILOT_INTEGRATION=1 bun test apps/server/src/engines/integration.test.ts` | Run the engine adapters against real database containers (needs Docker) |
| `bun run typecheck`                                                         | Type-check every workspace                                              |
| `bun run lint`                                                              | Check formatting and lint rules (Biome)                                 |
| `bun run format`                                                            | Apply formatting and safe lint fixes                                    |
| `bun run build`                                                             | Build the web UI into `apps/web/dist`                                   |
| `bun run compile`                                                           | Build the web UI and compile `dist/dpilot` (`dpilot.exe` on Windows)    |

## Run the binary

```sh
dpilot              # serves on 127.0.0.1:7311, or the next free port, and opens the browser
dpilot --port 8000  # use a specific port
dpilot --no-open    # print the link without opening a browser
dpilot --help
```

## Layout

```
apps/server     Hono API, Docker Engine API client, instance service, CLI and binary entry
apps/web        React + Vite UI
packages/shared Types shared by server and web
```

## Security

Dpilot can start containers and run SQL, so it only accepts requests from your own machine:

- The server listens on `127.0.0.1` only.
- Each run creates a random 256-bit token. The printed link exchanges it for an `HttpOnly`,
  `SameSite=Strict` session cookie and then removes it from the address bar.
- Requests must use a loopback `Host` (blocks DNS rebinding), and state-changing requests must
  come from a loopback `Origin` (blocks cross-site requests).
- Database ports are published on `127.0.0.1` only, so other machines can't reach them.
- Database passwords live in the container's environment, as the official images expect. Anyone
  who can run `docker inspect` on this machine can read them; use Dpilot for local development
  data only.
- Errors returned to the browser never include internal details. Docker's own error messages
  are passed through so you can act on them.
