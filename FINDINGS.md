# Daily workflow review

## Starting point

The original local UI test passed. The app already kept persistent sessions per connection, restored nonsecret profiles, ran either the selection or the full draft, offered table-name completion, paged tables in batches of 100, and compared complete keys and original values on updates. It already supported sorting, filtering, CSV and manual transactions. The original test executed a batch containing CREATE and INSERT with one shortcut.

## Comparison and decisions

- [Chat2DB](https://chat2db.ai/) emphasizes visual editing, filtering and sorting across engines. Strata had these core tools. Prioritize accurate edit targets and a fast grid. QueryDeck now supports both page-local search and a database-side filter and sort.
- [DBeaver SQL Editor](https://dbeaver.com/docs/dbeaver/SQL-Editor/) groups dialect-aware scripts, execution and results and supports multiple results. Keep the split view and keyboard selection behavior. Add local SQL files and make the existing last-result-only behavior explicit when reviewing batches.
- [DataGrip overview](https://lp.jetbrains.com/datagrip/features-overview/) pairs completion and database-object editing with safeguards. Add on-demand column suggestions, explicit write review and narrowly scoped column actions. Avoid extra permanent panels and any model dependency.

## Priority order

1. Protect targets. A regression test showed that SQLite could browse a temporary table instead of the main table selected in the explorer. Qualify table reads and updates, verify the target on save, reject MySQL shadowed edits and preserve optimistic old-value checks. Reopening a missing SQLite file now fails instead of creating an empty database. The manual SQL prompt shows the session context, exact text and likely consequences. This is a heuristic. A SELECT can still have side effects. Database permissions remain essential.
2. Make results responsive. Loading a table previously read columns twice. The page reply now includes metadata. Ordinary SELECTs avoid a catalog refresh. Custom results render 100 rows at a time, use one numeric collator and avoid grid updates on editor keystrokes. All loaded rows remain searchable, sortable and exportable. With a 1,000-row cap this is simpler than a virtual scroller. No background SQL replay.
3. Reduce repeated work. Load column names only for qualified references. Open a UTF-8 SQL file in a new tab and save an entire draft through an explicit file chooser. Keep history in memory. Add and rename columns from Structure with exact SQL and stale-preview checks. Avoid automated casts, drops or SQLite table rebuilds.

## Evidence

The [benchmark](tests/bench.cjs) drives the production frontend bundle in headless Chrome through the actual Rust fixture and in-memory SQLite. It intercepts the local page, with no HTTP server. A disposable 100,000-row, 12-column events table returns the newest 1,000 rows. Each run times Run to the expected first row plus two animation frames, then a numeric header sort plus two frames. It verifies the first sorted ID is 99,001. One warm-up precedes seven measured runs per build. Each sample records the JavaScript heap after forced collection and the Rust fixture’s resident set from ps. The baseline used the original bundle and fixture before modifications. See [baseline](evidence/before.json), [first improved run](evidence/intermediate.json) and [final](evidence/after.json).

| Median | Original | Final |
|---|---:|---:|
| Run to rendered result | 153.5 ms | 67.8 ms |
| Sort to rendered result | 100.1 ms | 33.4 ms |
| Mounted body cells including row numbers | 13,000 | 1,300 |
| JavaScript heap | 17.69 MiB | 7.69 MiB |
| Rust fixture RSS | 10.17 MiB | 25.67 MiB |

The frontend got faster and its retained heap fell. The Rust resident set increased by 15.5 MiB. Its cause is unconfirmed. The two memory measures cover different things and cannot establish total app memory. These are local Chrome 159 measurements with a debug Rust fixture, not native WebKit, remote latency or a long-session leak test.

[Local checks](evidence/checks.txt) cover 15 Rust tests, five editor tests and a Chrome UI journey through two connections, reconnect, inline edit, column preview, cancellation, confirmed add/rename, SQL selection, completion, paging, filtering, errors and draft discard. [Opt-in server checks](evidence/servers.txt) used fresh loopback PostgreSQL 17 and MySQL 8.4, with TLS off, temporary test-only authentication and cleanup. These covered composite keys, nulls, Unicode, stale rows and schema, target context, invalid SQL recovery, and temporary-table protection. Remote TLS and native file chooser interaction remain unverified. The script read/write helpers have a real local round-trip test.

## Next

1. PostgreSQL now streams the response into the capped grid (see PERFORMANCE.md). Queued and active manual query cancellation now work on all three engines, subject to server capabilities. The connection worker waits for control delivery, and retires ambiguous PostgreSQL sessions. MySQL checks a session marker through a short-lived control connection. Disconnect is not cancellation.
2. Measure indexed type-aware comparisons and deep paging for custom views. Add a clear active transaction indicator and explicit commit or rollback actions. The isolated PostgreSQL and MySQL fixtures exercise certificate validation.
3. Provide an engine-specific plan view for one selected statement. Plain EXPLAIN is available in the editor now. Avoid automatic ANALYZE because it can execute the statement. Consider advanced column changes only with dependency, conversion and locking checks.
