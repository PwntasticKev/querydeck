# QueryDeck performance checks

Use the same machine, browser version and Rust build profile for both builds. These tests use the existing macOS development toolchain, a minified UI and the debug Rust fixture. They do not establish release-build timings, native WebView launch time, Windows performance or network latency to hosted servers.

## Reproduce a comparison

Before editing, build the original and save its outputs once. Keep this directory until comparison is complete. Only use locally built fixtures you trust.

```sh
./limit npm run build
./limit cargo build --offline --locked -j 4 --bin fixture
mkdir -p target/perf-base evidence
cp dist/app.js dist/app.css ui/index.html target/debug/fixture target/perf-base/
./limit node tests/bench.cjs > evidence/perf-before.json
```

After editing, use the same compiler and browser. Run these commands one at a time.

```sh
./limit npm test
./limit cargo build --offline --locked -j 4 --bin fixture
./limit node tests/workflows.cjs --compare > evidence/workflows.json
./limit node tests/bench.cjs > evidence/perf-after.json
HOMEBREW_NO_AUTO_UPDATE=1 QUERYDECK_BENCHMARK=1 ./limit tests/servers.sh
```

For a single build, use `./limit npm run benchmark:workflows`. The separate server script requires the existing PostgreSQL 17, MySQL 8.4 and OpenSSL tools. It initializes two temporary loopback servers, runs integration tests and, with the benchmark flag, writes `evidence/drivers.json`. Its exit trap stops the servers and removes the temporary directories.

## What is timed

- **Workflow measurements** use offline Chrome with the bundled local assets and the actual Rust bridge over standard input and output. Each build gets one warm-up and 11 recorded trials in alternating order. Every trial opens an isolated page and a new Rust process. Startup starts at page navigation and ends when the sample results are laid out. Other timings start at the button click and end when the expected DOM change has completed layout. Browser launch, data preparation, human typing time and display scanout are excluded.
- **Dataset** uses an in-memory SQLite table with 100,000 rows and 12 columns plus 500 synthetic tables and the built-in sample. Catalog measures the first load after creation. Refresh repeats it with expanded columns and checks that previous fields disappear. Point lookup reads one primary key. The large query orders by descending key, retains 1,000 rows and displays 100 at a time. Result paging uses loaded rows. Table paging requests another 100 rows from Rust. Edit and save target a non-key field on the second result page.
- **Resource samples** measure Chrome's JavaScript heap after garbage collection and the Rust fixture's resident memory at the end of each run. Neither is a peak or total desktop memory measurement.
- **Frame-based checks** use the original seven-run benchmark on the 100,000-row table without the expanded catalog. They include animation-frame waits. They answer a different question from click-to-layout timings.
- **Driver comparisons** use an inline 10,000-row, 12-column query with the same 1,000-row cap. Each engine runs the original, optimized, optimized and original fixtures in sequence. Each process discards two warm-ups and records 11 samples. Round trips include the driver, Rust reply construction, the pipe and Node's JSON parsing. PostgreSQL and MySQL use verified TLS on loopback. A follow-up query checks that the session is still usable.

Small differences can reflect scheduling and allocator noise. Compare the raw runs along with medians. Keep checks for schema freshness, edit conflicts, transaction state, page boundaries and post-error session recovery in place when changing the data path.

## Streaming and page navigation

Save a matched debug baseline before making changes. Keep the original fixture and its bundled assets together in an empty directory. Rebuild the candidate and run each check separately.

```sh
mkdir target/daily-base
cp dist/app.js dist/app.css ui/index.html target/debug/fixture target/daily-base/
# After changing the implementation
./limit npm run build
./limit cargo build --offline --locked -j 4 --bin fixture
HOMEBREW_NO_AUTO_UPDATE=1 QUERYDECK_DEEP=1 ./limit tests/servers.sh
./limit node tests/workflows.cjs --daily > evidence/daily-workflows.json
```

The deep-page test on macOS loads 200,000 rows into a fresh synthetic table per process. Each engine runs baseline, candidate, candidate, baseline. The medians in `evidence/deep.json` cover 16 warm observations per build for first page, second page, next page after row 180,000 and single-row lookup. Both versions read the preceding page outside the timer. A deletion below the cursor distinguishes a true seek from an offset read. PostgreSQL also returns 200,000 rows with a 144-byte text field six measured times per build. The harness verifies the retained rows, truncation and session reuse. Peak RSS is the median of two fixture process peaks from macOS time -l, including setup and all queries. Database servers, browser and native shell are excluded.

The exploratory `evidence/deep-all-seeks.json` run found that verifying integer keys on every remote page added cost on page two. The final UI asks for a seek starting at offset 15,000 on PostgreSQL and 30,000 on MySQL. These are heuristics based on local latency and skip costs. A remote connection with higher latency can break even later. SQLite has no network round trip. Unsupported key shapes still fall back to offsets on the Rust side. Direct jumps and Previous remain offset-based. PostgreSQL streams messages but still transfers every row. Individual large cells can still consume significant memory.

### Local results

| Median | Baseline | Candidate |
| --- | ---: | ---: |
| SQLite deep Next | 1.45 ms | 0.19 ms |
| PostgreSQL deep Next | 6.87 ms | 1.04 ms |
| MySQL deep Next | 14.42 ms | 3.05 ms |
| SQLite second page | 0.17 ms | 0.19 ms |
| PostgreSQL second page | 0.67 ms | 0.62 ms |
| MySQL second page | 0.80 ms | 0.77 ms |
| PostgreSQL full query | 202.37 ms | 200.81 ms |
| PostgreSQL fixture peak RSS | 118.39 MiB | 14.00 MiB |
| SQLite fixture peak RSS | 15.56 MiB | 15.82 MiB |
| MySQL fixture peak RSS | 14.91 MiB | 15.08 MiB |

The 11-trial browser comparison in `evidence/daily-workflows.json` showed little movement. Startup went from 128.5 to 126.0 ms, catalog load from 29.4 to 29.2 ms, large results from 33.9 to 33.6 ms, edit entry from 2.7 to 2.8 ms and save from 6.9 to 6.7 ms. Table browsing went from 16.0 to 16.5 ms and paging from 16.0 to 16.1 ms. Post-collection heap was 9.33 versus 9.37 MiB and end-of-run fixture RSS was 28.80 versus 28.81 MiB. These small differences do not establish a general UI speedup.

## Row actions, cancellation and table views

The reference for this pass is the previous streaming and paging build. Before editing, copy its freshly built debug fixture and assets into an empty directory.

```sh
mkdir target/actions-base
cp dist/app.js dist/app.css ui/index.html target/debug/fixture target/actions-base/
# Rebuild and verify the candidate before collecting either comparison.
./limit npm test
./limit cargo build --offline --locked -j 4 --bin fixture
HOMEBREW_NO_AUTO_UPDATE=1 QUERYDECK_LATENCY=1 ./limit tests/servers.sh
./limit node tests/workflows.cjs --actions > evidence/actions-workflows.json
```

The opt-in latency harness relays encrypted PostgreSQL and MySQL traffic on loopback only. A timer adds 10 ms in each direction. It changes no system settings. Each engine gets four new connections in baseline, candidate, candidate, baseline order. After a warm-up, each measures five page requests on the same session. Each request reads 100 rows at offset 100 from the same 200-row synthetic table with gapped 64-bit keys. Timings include serialization and pipe communication. Connection setup and data creation are excluded. Timer scheduling, TLS record boundaries and local load can add variance.

| Median elapsed time | Baseline | Candidate |
| --- | ---: | ---: |
| PostgreSQL 17 | 67.55 ms | 45.17 ms |
| MySQL 8.4 | 89.41 ms | 67.80 ms |

The page now returns scope and column metadata from one query. It still verifies MySQL temporary-table shadowing and fetches live metadata. This removed one round trip in the measured case. Missing metadata can need a separate scope lookup. These results cover local TLS with simulated delay. WAN throughput, provider-specific behavior and long-distance connection setup remain unmeasured. See `evidence/latency.json` for raw observations.

The offline Chrome comparison used the 100,000-row SQLite workload and 500-table catalog described above. In the first attempt, a separate button in every row and re-rendering old cells while a page was loading increased page latency from 15.7 to 20.5 ms. The final build gives each row-number cell keyboard button behavior and makes the previous page inert during loading. The final 11-trial comparison is below. Raw runs are in `evidence/actions-intermediate.json` and `evidence/actions-workflows.json`.

| Median | Baseline | Candidate |
| --- | ---: | ---: |
| Startup to sample layout | 115.2 ms | 120.6 ms |
| Catalog | 26.4 ms | 26.9 ms |
| Point query | 6.1 ms | 6.4 ms |
| Large query | 31.3 ms | 31.5 ms |
| Open table | 15.4 ms | 16.6 ms |
| Next table page | 15.4 ms | 14.8 ms |
| Enter edit | 2.6 ms | 2.5 ms |
| Save edit | 6.1 ms | 6.1 ms |
| Browser heap | 9.62 MiB | 9.68 MiB |
| Fixture RSS | 28.70 MiB | 29.05 MiB |

The added controls have a small cost on initial table render. Startup varied across runs. The median in the first comparison was 120.2 versus 120.1 ms. Neither comparison measures native desktop startup. No general local speedup is established.

## Workspace navigation

The [paired workspace runs](evidence/ui-workflows.json) compare the saved pre-change UI and the updated bundle using the debug Rust fixture and offline Chrome. Run `./limit node tests/workflows.cjs --ui` with the previous app.js, app.css, index.html and fixture saved in target/ui-base. Each build has one warmup and 11 measured trials in alternating order. Each trial starts with its own process and SQLite database. The synthetic workload adds 500 tables and a 100,000-row table with 12 columns.

Median times to the expected DOM state with layout resolved, in milliseconds, exclude display frame scheduling and native app startup.

| Operation | Before | After |
|---|---:|---:|
| Initial sample grid | 114.2 | 115.6 |
| Catalog | 25.7 | 25.5 |
| Load 1,000 results | 29.4 | 29.8 |
| Save cell | 5.8 | 5.8 |
| Next table page | 14.0 | 12.6 |
| Return to query tab | 10.2 | 10.9 |

The tab return probe measures when results appear. Only the updated build restores the previous sort. Clicking the already active table now issues zero page requests, checked in the workspace test. Median post-GC JavaScript heap was 9.57 MiB for both builds. Median fixture RSS went from 29.08 to 29.06 MiB. These are end-of-trial samples, not peak memory measurements. Small differences may reflect noise. Many tabs with long undo histories were outside the workload.

## Running query cancellation

[Five paired trials per server](evidence/cancel-times.json) used disposable loopback PostgreSQL 17 and MySQL 8.4 with verified TLS. Each trial opened a new session, sent an 800 ms sleep query, waited 100 ms, requested cancellation and immediately queued SELECT 42. Timing started at the cancel request and ended after both requests and the follow-up query replied. The test checked the value 42 every time. The order alternated between the saved debug fixture and the updated one.

| Median time to next result | Before | After |
|---|---:|---:|
| PostgreSQL | 701.2 ms | 9.8 ms |
| MySQL | 704.2 ms | 6.9 ms |

The previous build refused running cancels and waited out the sleep. This measures time saved by interrupting that particular workload. Network latency, server permissions and whether the operation can be interrupted affect the result. These timings do not predict improvements in normal SQL execution.

To reproduce, preserve the earlier debug fixture in target/pass-base/fixture, build the current debug fixture, then run `QUERYDECK_CANCEL_BENCH=1 ./limit bash tests/servers.sh`. The harness creates temporary server data directories, certificates and credentials and deletes them on exit.

## Workspace and query pass

The [workflow comparison](evidence/flow-workflows.json) alternates the saved pre-change build in target/flow-base and the new debug build. Each has one untimed trial and 11 timed trials with a fresh offline Chrome page and a Rust fixture. A synthetic SQLite database contains 100,000 events and 500 extra tables. Timings end at the expected DOM state with layout resolved. They exclude presentation on a physical display. The indexed lookup took 6.9 ms before and 6.7 ms after. The large result took 33.4 and 31.6 ms, retaining 1,000 rows and mounting 100. Startup took 126.4 and 128.0 ms. Treat these small differences as noise. Median JavaScript heap after collection was 9.68 and 9.75 MiB. The Rust process used 29.42 and 29.03 MiB resident memory at the end, not peak memory.

The [simulated remote workload](evidence/flow-latency.json) returns 100 editable rows over verified loopback TLS from a disposable 200-row events table. A relay delays each direction 10 ms. Two sessions per build per engine each discard a warmup and time five requests, alternating the build order. The median includes IPC and fresh metadata verification. Removing one metadata round trip reduced PostgreSQL from 67.6 to 45.9 ms and MySQL from 98.3 to 70.0 ms. This change applies to verified single-table results. It does not speed up arbitrary joins or reduce time spent executing SQL on the server.

The [search measurements](evidence/flow-search.json) use 100 timed samples after five warmups. Looking up the last statement of a 150-statement SQLite document took 0.613 ms parsing from scratch and 0.001 ms with the unchanged document cached. A changing two-word filter over 1,000 catalog entries took 0.039 ms. These are helper timings only.

Run `./limit node tests/workflows.cjs --flow` with a baseline directory containing index.html, app.js, app.css and fixture. Run `QUERYDECK_QUERY_LATENCY=1 QUERYDECK_HISTORY_UI=1 ./limit bash tests/servers.sh` for disposable server checks. No native Windows timings or live cloud measurements were taken.

## Wide results and typing

These numbers use a stand-in backend, not the Rust fixture. [tests/wide-page.cjs](tests/wide-page.cjs) answers inside the page with generated rows, so both builds see the same data and nothing but the interface is measured. They say nothing about SQL, drivers or native window startup. Save the original `app.js`, `app.css` and `index.html` in target/perf-base first, then run:

```sh
npm run build
node tests/grid-bench.cjs --compare --trials 7 --columns 100
```

Each build gets a fresh page per trial, one untimed trial and seven recorded ones, in alternating order. Run, page, sort and startup are times to the expected DOM state with layout resolved. The per-step rows are main-thread script, style and layout time from the browser's own counters, divided by the number of steps. They leave out painting. Taken on Windows 11 with Edge 159 on a PC busy with other work, with no compiler running during the recorded sets. The table shows medians in milliseconds, with the range of all seven trials in brackets.

| 100 rows on screen | 100 columns, before | after | 200 columns, before | after |
| --- | ---: | ---: | ---: | ---: |
| Run query | 288 (259-306) | 105 (90-152) | 658 (628-745) | 136 (129-152) |
| Next page | 251 (228-291) | 50 (47-54) | 346 (330-391) | 56 (51-64) |
| Sort | 207 (178-235) | 39 (34-45) | 385 (358-435) | 42 (41-44) |
| Resize a column, per step | 36.5 (33.6-41.3) | 11.9 (10.9-12.8) | 63.9 (60.6-67.5) | 14.2 (13.5-14.8) |
| Drag a selection, per step | 12.0 (7.7-13.9) | 5.7 (5.2-7.3) | 20.7 (19.9-23.3) | 8.3 (7.4-9.0) |
| Arrow key | 4.3 (3.9-6.2) | 4.6 (4.1-5.5) | 5.7 (5.4-6.1) | 6.2 (5.4-7.9) |
| Scroll sideways 100 px | 0.1 (0.1-0.1) | 6.0 (5.4-6.5) | 0.1 (0.1-0.1) | 6.7 (6.4-7.1) |
| Cells mounted | 10,100 | 1,700 | 20,100 | 1,700 |
| Heap after collection, MiB | 14.7 | 11.2 | 21.7 | 13.9 |

Layout was the largest cost and grew with every mounted cell. A result with more than 30 shown columns now mounts only the columns within 600 px of the viewport, plus any holding focus, an open edit or selected text. Column widths are added up from the data, within about 2 px of the browser's own choice in a 60-column sample. **Sideways scrolling got more expensive.** It used to need no script at all and now averages 6 to 7 ms per 100 px, because columns are mounted as they come near. A fast drag of the scrollbar can briefly show empty cells. Arrow keys did not improve. Results of 30 columns or fewer keep every cell, and a 12-column result showed no difference beyond noise.

Typing used to serialize every open draft twice and write it to storage on each key. Drafts are now written at once after a pause and then at most once a second, and also when the page is hidden or the app quits. With 1 MB of drafts in 20 tabs a key went from 13.5 (13.1-13.6) to 5.6 (5.4-5.9) ms. With one short draft it stayed at about 4 ms. If the app is killed outright, up to the last second of typing can be lost.

Two ideas did not pay off and were left out:

- **Splitting the bundle.** Removing the SQL formatter, minimap, CSV parser, Settings, History and Connect altogether saved 196 KB of 1,100 KB. From script load to the first grid took 384 ms (315-1,057) with them and 400 ms (290-524) without, over 12 trials. Loading them later cannot do better than leaving them out.
- **Memoizing table tabs.** Table grids re-render with the app while query grids skip it. Opening or closing Settings took 0.2 to 0.3 ms more script with a table open, and changed no rows either way.

[tests/wide-ui.cjs](tests/wide-ui.cjs) guards this with counts instead of timings: cells mounted, row changes while typing and storage writes per burst of keys. It also covers the keyboard, copy, find, editing and selection for columns outside the viewport.
