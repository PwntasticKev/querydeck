# Chat2DB workflow gap audit

Date: 2026-12-15. QueryDeck baseline: 0.4.0 at `7e23e44`. This audit is based on reading the code and docs only. It did not connect to any database, read any credentials or run any builds.

Out of scope because other threads are handling them: SSH tunnels (`t3/ssh-connection-support`) and MySQL TLS diagnostics (`t3/fix-mysql-tls-diagnostics`). Neither appears below, but some items here touch the same files, and the sequencing notes say which.

## Sources

- QueryDeck: `README.md`, `FINDINGS.md`, `CLAUDE-INTEGRATION.md`, `src/` and `ui/`. The IPC surface in `src/bridge.rs` is small: open, test, scope, catalog, columns, page, query, edit, preview/apply row, preview/apply column, export, scripts and cancel.
- Chat2DB: the public docs at `chat2db.ai/resources/docs/*`, the pricing page, the Pro and Local changelogs, and `github.com/OtterMind/Chat2DB` (the old `CodePhiliaX` repo now redirects there). These sources disagree on what each edition includes. The marketing tables seem older than the Community source, which ships import/export, schema sync, ER diagrams and dashboards.

## Capability comparison

Status key: Yes = QueryDeck has it, Partial = some of it, No = missing.

| Workflow | Chat2DB (public docs) | QueryDeck 0.4.0 | Status |
|---|---|---|---|
| Engines | 30 to 40+ (MySQL, PG, SQLite, SQL Server, Oracle, ClickHouse, DuckDB, Snowflake, Mongo, Redis and more) through JDBC | SQLite, PostgreSQL, MySQL. MariaDB, CockroachDB and Aurora are untested presets | Partial |
| TLS, custom CA | Has an SSL model, but the form is not documented | Verified TLS by default, CA file, plaintext only on loopback | Yes |
| Environment tag or colour (prod/test) | Env tag, identity colour, editor watermark | None | No |
| Connection groups | Yes | Search only | No |
| Import connections from Navicat, DBeaver or DataGrip | Yes (decrypts their saved passwords) | No | No, see clarification 5 |
| Browse several schemas or databases | Yes | Current database or schema only, up to 1,000 relations | Partial |
| Completion | Tables, columns, functions | Tables, plus columns after a dot | Partial |
| Formatting | Yes | Yes (`ui/format.mjs`) | Yes |
| Run selection, statement or all | Current statement or line | Selection, statement at the caret, or all, with write review | Yes |
| Saved queries and snippets | Saved consoles, snippets | `.sql` open and save only. Drafts last for the session only | Partial |
| History | Persistent, filtered by source | 100 in memory plus 20 pins, cleared on quit | Partial (by design) |
| Explain | Documented only for Oracle, DM and Informix | Native EXPLAIN on all three engines, never ANALYZE | Yes (ahead) |
| Multiple result sets | Yes | Last result only | No |
| Grid editing, insert, clone, delete | Yes, needs a unique key | Yes, with a verified target, old-value check and SQL preview | Yes (safer) |
| Filter and sort | Per-column WHERE and one ORDER BY | One DB-side text/null filter plus one sort, and local sort on loaded rows | Partial |
| Page size | 10 to 100,000 | Fixed: 100 per page, 1,000-row query cap | Partial |
| Copy rows as INSERT, UPDATE, TSV, Markdown or IN list | Yes | Table name only (`RelationMenu.jsx`). No cell or row copy | No |
| Large value, JSON or binary viewer | Yes | No | No |
| Transaction indicator, commit and rollback | Not documented | Manual SQL only. FINDINGS lists it as next | No |
| Cancel a running query | Not documented | All three engines | Yes (ahead) |
| Structure: columns | Yes | Name, type, key | Yes |
| Structure: indexes, foreign keys, constraints, DDL | Yes | No | No |
| Create or alter tables visually | Full table designer | Add column and rename column only | Partial |
| ER diagram | Yes | No | No |
| Schema compare and sync | Yes (paid per the pricing page, but in the Community source) | No | No |
| Export | CSV, XLS, XLSX, SQL. Whole database or table, structure only or with data | CSV only: page, loaded rows or full table streamed | Partial |
| Import | CSV, XLSX, JSON, SQL with mapping and resume | No | No |
| Dump, backup, migration | DBMotion plugin (MySQL to MySQL), structure export | No | No |
| AI: text to SQL, explain, optimise, fix errors | Bring your own model (OpenAI, Claude, Gemini) or hosted | None. Draft-only Claude handoff is design only | No, see clarification 2 |
| Charts and dashboards | Yes | No | No |
| Teams, roles, SQL approval, masking | Team and Enterprise | None. Local-only by design | Out of scope |
| Platforms | macOS, Windows, Linux, Docker/web | macOS (signed), Windows (built, not yet tested) | Partial |

QueryDeck is already ahead on safety in several places: edit target verification, old-value checks, write review, cancellation, TLS defaults, and no telemetry or cloud. The plan below keeps those guarantees, so every new write path follows the preview-then-confirm pattern already used in `RowChange.jsx` and `schema.rs`.

## Prioritized plan

Effort: S is a day or less, M is 2 to 4 days, L is a week or more.

### P0: daily-driver gaps (small, read-mostly, fit the local-first design)

1. Transaction state and commit/rollback controls (M). After each manual query, show whether the session is inside a transaction. On PostgreSQL that comes from the `ReadyForQuery` status. On MySQL it comes from `@@in_transaction` or the server status flags. On SQLite it comes from `sqlite3_get_autocommit`. Add explicit Commit and Rollback buttons that go through the existing review prompt. FINDINGS.md already lists this as the next step, and it matters because every tab on a connection shares one session.
2. Grid copy (S). Copy a cell, the selected rows as TSV, as JSON, and as INSERT statements quoted for the engine, all done in the UI from loaded rows. Binary placeholders stay as placeholders. Chat2DB's most-used grid actions.
3. Value viewer (S). A read-only panel for long text and JSON (pretty-printed) with copy. Binary shows only its size and stays a placeholder. Editing goes through the existing inline editor.
4. Read-only structure details (M). Add indexes, foreign keys, unique and check constraints, and a "Show DDL" view. Sources per engine:
   - SQLite: `sqlite_master.sql` and `pragma_index_list` / `pragma_foreign_key_list`.
   - MySQL: `SHOW CREATE TABLE` and `information_schema.statistics` / `key_column_usage`.
   - PostgreSQL: `pg_index` with `pg_get_indexdef` and `pg_constraint` with `pg_get_constraintdef`. PostgreSQL has no native CREATE TABLE output, so label the result "reconstructed".
   This is the base for the ER diagram and schema compare later.
5. Schema and database switcher (M). Today the explorer is limited to `current_schema()` or `database()` (`src/lib.rs` `columns_sql`, `catalog`). Add a picker that changes the session's `search_path` or `USE`, shown in the existing session-context line. Every tab shares the session, so the switch has to be visible to every tab. Edit targeting must keep qualifying by schema, as `schema.rs` does today.

### P1: workflow breadth

6. Multiple result sets (M). Return every result from a batch as a separate result tab, keeping the per-result 1,000-row cap. This needs grid lists in `Grid` / `pg_stream.rs` / `mysql_query`. Today a script shows only its last result.
7. Export formats (M). Add JSON (array or NDJSON) and SQL INSERT to the existing streaming exporter in `src/export.rs`, which already does atomic temp-file writes. Also add "export full query result" that streams past the 1,000-row grid cap. XLSX would need a new crate, so leave it until someone asks for it.
8. CSV import into an existing table (L). Steps: pick a file, preview, map columns, choose a mode (insert only), then confirm. Run it in one transaction with a row-count summary. Bind parameters, never build SQL from strings. Cap the preview size. Leave creating a table from a CSV for later.
9. Connection environment tag, colour and optional read-only guard (M). A "production" tag tints the tab bar and connection, and makes the write review prompt stricter. An opt-in read-only profile refuses non-SELECT statements on the client and, where the engine supports it, opens with `SET SESSION TRANSACTION READ ONLY` or `default_transaction_read_only`. This changes `Connect.jsx` and the profile shape, so start it after the SSH branch merges. See clarification 4.
10. Connection groups or folders (S). This also touches the profile shape and `Sidebar.jsx`, so it goes after SSH, the same as item 9.
11. Saved queries (M, needs a decision). An opt-in, named snippet library stored in a local file the user picks, never in WebView storage by default. Drafts and history stay session-only unless the user turns persistence on. See clarification 3.
12. Better completion (M). Complete columns without needing a dot, using the tables in the FROM clause, plus engine keywords and functions. Load lazily from the existing `columns` action.

### P2: larger or decision-gated

13. Table designer (L). Create table, drop or alter columns, and add or drop indexes, each with the same preview, stale-check and apply flow as Add column. Leave out SQLite table rebuilds and type changes that cast data, as FINDINGS.md already decided.
14. ER diagram (M, after item 4). A read-only diagram for one schema, drawn from foreign-key metadata and laid out locally.
15. Schema compare (L, after item 4). Compare two connections or schemas and generate DDL for review. Never apply it automatically.
16. More engines (L each). SQL Server, DuckDB, ClickHouse or Oracle would each need a new Rust driver and new paging, edit and cancel paths. See clarification 1.
17. AI assist (L, gated). `CLAUDE-INTEGRATION.md` currently allows only a paired, draft-only `propose_sql`, with no schema or results going to a model. Chat2DB's text-to-SQL works because it sends schema context to a model. See clarification 2.
18. Linux build (M). Wry and tao support it, but it needs CI and packaging. Only worth doing if someone needs it.

### Not planned

- Team roles, approvals, masking, cloud sync, web or Docker hosting. These go against QueryDeck's local-only, no-account design.
- Charts and dashboards, unless clarification 6 says otherwise.
- Data migration between servers.

## Coordination with the parallel threads

- SSH (`t3/ssh-connection-support`) will most likely change `ui/Connect.jsx`, `ui/engines.mjs` (`serverUrl` and `connection`), `src/server.rs` (`connect_pg` and `connect_mysql`) and the profile shape. Items 9 and 10 change the same profile and form, so run them after SSH merges.
- MySQL TLS (`t3/fix-mysql-tls-diagnostics`) is centred on `src/server.rs` (`connect_mysql`, `load_roots` and error text). No P0 item touches those functions. Item 1 adds MySQL session status reads in `mysql_query` in the same file, so expect a small merge there.
- P0 items 2, 3 and 4 live in the grid, the table view and new read-only catalog queries, so they can start now without conflicts.

## Needs clarification from you

1. Which workflows are the target? The request says "the Chat2DB database workflows we need" without listing them. This plan assumes a daily SQL client for PostgreSQL, MySQL and SQLite. If you need SQL Server, Oracle, ClickHouse, Mongo or Redis, the priorities change (item 16).
2. AI: should QueryDeck send schema metadata, meaning table and column names, to a model to get Chat2DB-style text-to-SQL? That reverses the current documented stance, so it is your call. The draft-only handoff without schema could ship first.
3. Persistence: is saving query history or saved queries to disk acceptable, if it is opt-in and in a file you choose? Today it is deliberately session-only.
4. Read-only and production guard (item 9): this is a safety guard on the client side, not a change to database security. Confirm it is in scope and not owned by the TLS or SSH threads.
5. Importing connections from Navicat, DBeaver or DataGrip: Chat2DB does this by decrypting their stored passwords. QueryDeck could import host, port, user and database only, without passwords. Do you want it at all?
6. Dashboards and charts: needed, or out of scope?
7. Windows: is Windows support a release requirement? It affects when a native Windows test pass needs to happen, because every new feature adds to it.

## Caveats

- Chat2DB edition boundaries are uncertain because its docs, pricing page and source disagree. The comparison uses what the Community source ships.
- QueryDeck's status comes from reading the code and README. Nothing was exercised against live servers.
- docs.chat2db.ai returned 403 to automated fetches. The same pages under chat2db.ai/resources/docs were used instead.
