<div align="center">

<img src="ui/QueryDeck.png" alt="QueryDeck icon" width="128" height="128">

# QueryDeck

**A fast, local, offline-first SQL client for macOS and Windows.**
SQLite, PostgreSQL and MySQL in one native window. No account, no cloud, no telemetry.

[![Latest release](https://img.shields.io/github/v/release/PwntasticKev/querydeck?label=release&color=4f5bd5)](https://github.com/PwntasticKev/querydeck/releases/latest)
[![CI](https://github.com/PwntasticKev/querydeck/actions/workflows/ci.yml/badge.svg)](https://github.com/PwntasticKev/querydeck/actions/workflows/ci.yml)
![macOS](https://img.shields.io/badge/macOS-universal-222?logo=apple)
![Windows](https://img.shields.io/badge/Windows-x64-222?logo=windows)
![Built with Rust](https://img.shields.io/badge/built%20with-Rust-b7410e?logo=rust)

[**Download the latest release**](https://github.com/PwntasticKev/querydeck/releases/latest) · [User guide](docs/USER-GUIDE.md) · [Releases and updates](RELEASES.md) · [Performance](PERFORMANCE.md)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/readme/query-dark.png">
  <img alt="The QueryDeck query workspace: the sidebar lists the Storefront tables, the editor holds a select on customers and the results grid shows 48 rows" src="docs/media/readme/query-light.png">
</picture>

## Why QueryDeck

- **Truly local.** SQLite, sample data, the UI and its assets all ship inside one executable. There is no HTTP server, hosted backend, telemetry or cloud sync. Open it on a plane.
- **Fast by design.** A Rust core talks to a React and CodeMirror UI through in-process messages, not a network. Local queries often return in under a millisecond, and [the numbers are measured, not guessed](PERFORMANCE.md).
- **Safe writes.** Every edit, insert, delete and schema change shows you the exact SQL first, checks the original values before writing, and tells you when a transaction is open. Connections can be [read only](docs/USER-GUIDE.md#read-only-connections), and production ones get a stricter review.
- **Real connections.** PostgreSQL and MySQL use verified TLS by default, with SSH tunnels through your system OpenSSH and strict host key checks. Presets for MariaDB, CockroachDB, Amazon RDS and Aurora.
- **Yours to shape.** Light, dark and dimmed themes, nine accent colors, your own font and zoom, a configurable SQL editor and rebindable shortcuts.

## Install

1. [Download the latest release](https://github.com/PwntasticKev/querydeck/releases/latest).
2. **macOS:** open the `.dmg` and drag QueryDeck to Applications. Release builds are signed with a Developer ID and offer updates inside the app.
3. **Windows:** extract the `.zip` and run `QueryDeck.exe`. Windows needs the WebView2 runtime.

That's it. No QueryDeck account, API key, database server, background service or separate SQLite install. Rust and Node.js are only needed to contribute.

## A quick tour

QueryDeck opens on **Storefront**, a sample SQLite database that lives in memory and resets every launch, so you can poke at everything right away.

### Browse and edit tables

Click any table to page through its data. Double-click a cell to edit it, use the plus to insert a row, or right-click a row to copy, duplicate or delete it. Every write is previewed and verified before it runs.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/media/readme/table-dark.png">
  <img alt="The orders table open in the Data tab with 100 rows, a key icon on the id column and paging in the footer" src="docs/media/readme/table-light.png">
</picture>

### Everything one right-click away

Open data, inspect structure, build a query from chosen columns, pin a table or copy its name, straight from the sidebar.

<img alt="The right-click menu on the orders table with open data, open structure, query columns, pin and copy actions" src="docs/media/readme/table-menu.png">

### Structure, constraints and DDL

See columns, indexes, primary, unique, foreign key and check constraints, and the table's DDL with one-click copy. Add or rename columns with a reviewed SQL preview.

<img alt="The Structure tab for orders listing five columns, a primary key and a foreign key to customers, and the CREATE TABLE statement" src="docs/media/readme/structure.png">

### Query history that keeps up

Every manual run is kept on your device with its timing, row count and outcome. Search it, filter by connection or status, pin favorites, or reopen any query as a draft.

<img alt="The query history dialog with four completed Storefront queries and the details of the latest run" src="docs/media/readme/history.png">

### Connect to anything you run

SQLite files, PostgreSQL, MySQL, MariaDB, CockroachDB and Amazon RDS or Aurora. TLS is on by default, SSH tunnels are built in, and passwords are kept in Keychain.

<img alt="The new connection dialog with PostgreSQL selected, TLS required and connect through SSH checked" src="docs/media/readme/connect.png">

### Make it yours

<img alt="Settings showing light, dark, dark dimmed and system themes, nine accent colors and interface font and zoom" src="docs/media/readme/settings.png">

### Works in a narrow window too

<p>
  <img alt="QueryDeck at 390 pixels wide in dark mode showing the query editor and results" src="docs/media/readme/mobile-query.png" width="280">
  &nbsp;&nbsp;
  <img alt="QueryDeck at 390 pixels wide in dark mode with the sidebar drawer open" src="docs/media/readme/mobile-sidebar.png" width="280">
</p>

## Keyboard first

| Action                        | macOS                 | Windows                 |
| ----------------------------- | --------------------- | ----------------------- |
| Command palette               | `Cmd` `K`             | `Ctrl` `K`              |
| Run selection or whole editor | `Cmd` `Enter`         | `Ctrl` `Enter`          |
| Run statement at the cursor   | `Cmd` `Shift` `Enter` | `Ctrl` `Shift` `Enter`  |
| New query / close tab         | `Cmd` `T` / `Cmd` `W` | `Ctrl` `T` / `Ctrl` `W` |
| Switch to tab 1 to 9          | `Cmd` `1`…`9`         | `Ctrl` `1`…`9`          |
| Find tables and views         | `Cmd` `Shift` `F`     | `Ctrl` `Shift` `F`      |
| Search open tabs              | `Cmd` `Shift` `O`     | `Ctrl` `Shift` `O`      |
| Query history                 | `Cmd` `Shift` `H`     | `Ctrl` `Shift` `H`      |
| New connection                | `Cmd` `Shift` `N`     | `Ctrl` `Shift` `N`      |
| Cancel the running query      | `Cmd` `.`             | `Ctrl` `.`              |
| Settings                      | `Cmd` `,`             | `Ctrl` `,`              |

Every binding can be changed under Settings, Shortcuts.

## Your data stays yours

- Release builds check GitHub for a newer QueryDeck at launch and every six hours. That request carries no connection, query or usage data. Development builds never check.
- Connection profiles, the theme, preferences, open query tabs and query history live in local WebView storage, so your drafts come back after a restart. **Results are never saved, and passwords go to Keychain, not into that storage.**
- Saved connections open at launch and reconnect by themselves. You can turn this off in Settings. Passwords are kept in Keychain or Windows Credential Manager. Server connections talk only to the database you chose. For fully offline use, stick to local SQLite files or in-memory databases.

Every detail, from cancellation semantics to TLS rules and editable result sets, is in the [user guide](docs/USER-GUIDE.md).

## Development

Use a recent Rust toolchain supporting edition 2024, Node.js 22 and Xcode Command Line Tools on macOS or the MSVC x64 build tools and Windows SDK on Windows. Run from this directory with the existing dependencies.

```sh
npm start
```

Run `./package.sh` for a locally signed development app. Quit any running copy before rebuilding. This build targets the local architecture and has no Apple notarization.

`npm test` builds assets, runs Rust tests and exercises the interface in local Chrome on macOS or Edge on Windows with a line-oriented bridge to the real Rust database code. Screenshots go to the screenshots directory. The browser fixture runs with networking disabled, serves only bundled assets, and checks that restoring profiles opens only Storefront. It simulates an update rejection. It does not emulate native open or save dialogs. Run `bash macos/test-update.sh` for filesystem and policy tests.

For release-mode UI testing, build with `cargo build --release --locked --bin fixture` and run `QUERYDECK_RELEASE_FIXTURE=1 npm test`. This uses the optimized Rust bridge for the browser journeys. The same flag selects that build for the server UI journey and workflow benchmark. CI exercises the optimized bridge on macOS. Native packaging and signing require separate checks.

`tests/servers.sh` runs the opt-in database integration test using temporary Homebrew PostgreSQL 17 and MySQL 8.4 instances on loopback. It then starts a disposable OpenSSH server on 127.0.0.1 with generated keys and connects to both databases through it. `cargo test --test ssh_tunnel -- --ignored` runs the SSH checks alone: unknown, changed and pinned host keys, a passphrase-protected key through the askpass handoff, and forwarding. They never write to `~/.ssh` and contact no other host. `node tests/ssh-ui.cjs` checks the connection dialog with stubbed SSH replies. OpenSSL creates a disposable test CA and server certificate inside the temporary directory. The tests check rejection of an unknown CA, verified TLS with the supplied CA and a separate loopback probe without TLS. The script shuts them down and removes its temporary data. `cargo test --test connect_diagnostics` needs no database server: a fake MySQL listener on an ephemeral loopback port and a disposable OpenSSL CA check address fallback for `localhost`, the unreachable-host message and explanations for certificate failures, including RDS certificates without extended key usage and rejection of client-only certificates. After building the UI and debug fixture, run `QUERYDECK_HISTORY_UI=1 ./limit bash tests/servers.sh` to also exercise cross-connection history, background completion and session changes in the browser.

Run `npm run benchmark` for the frame-based grid check or `npm run benchmark:workflows` for the offline startup, schema, query, edit and paging measurements. See [performance checks](PERFORMANCE.md) for paired comparisons and disposable server tests.

Run `npm run icons` on macOS to regenerate the transparent QueryDeck PNG, Finder icon, Windows window icon and MSIX logos from the same skateboard mark as the sidebar. The script uses the existing local browser and iconutil.

Run `node scripts/readme-shots.cjs` after `npm run build` and `cargo build --bin fixture` to refresh the README screenshots in `docs/media/readme` from the real interface and the Rust fixture.

---

QueryDeck was previously named Strata. The macOS bundle identifier and embedded page origin are unchanged so local profiles carry over. See the [workflow review](FINDINGS.md) and the [proposed Claude draft handoff](CLAUDE-INTEGRATION.md); no AI integration is enabled. Report security issues as described in [SECURITY.md](SECURITY.md).
