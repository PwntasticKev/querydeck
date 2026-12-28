# QueryDeck releases

The app displays its version under About and updates in the sidebar. The Rust and npm package versions must agree.

## Automatic releases from GitHub

Every merge to `main` runs `.github/workflows/release.yml`:

1. Runs the full CI suite (Rust tests, unit tests, the Chrome UI journey, update helper tests and a Windows build). A manual run can skip it: `gh workflow run release.yml -f skip_tests=true`.
2. Sets the release version to `<major>.<minor>` from `package.json` plus the workflow run number, for example `0.4.17`. To start a new minor or major line, change `package.json` and `Cargo.toml` in a pull request. The patch number always comes from the run number, so versions only go up.
3. Builds a universal macOS app (Apple silicon and Intel), signs it with the Developer ID, notarizes and staples it, and packages a `.zip` (used by in-app updates) and a `.dmg` (for first installs).
4. Builds the Windows x64 executable as a `.zip`.
5. Publishes a GitHub release `v<version>` with the files and `SHA256SUMS.txt`, and marks it as the latest.

Signing secrets live in the `release` GitHub environment, which only `main` can use. Set them once with `scripts/set-release-secrets.sh` on the Mac that holds the Developer ID certificate. Until they are set, the workflow fails and nobody receives the new version. A daily run retries when the latest release does not match `main`, for example after no macOS runner was available.

Only the run for the newest commit on `main` publishes. Release runs queue one at a time, so an older run can fall behind `main`, and GitHub refuses to let the workflow's own token tag a commit whose workflow files differ from `main`'s (`HTTP 403: Resource not accessible by integration`). An older run therefore skips with a notice, and the newer run's release includes its changes. Skipped runs leave gaps in the patch numbers.

### How people install and stay updated

- First install: download `QueryDeck-<version>-macos.dmg` from the latest release and drag QueryDeck to Applications. Windows: download the `.zip`, extract `QueryDeck.exe` and run it. It is unsigned, so SmartScreen may warn.
- macOS updates: release builds check `api.github.com` for the latest release at launch and every six hours. A newer release is downloaded into `~/Library/Caches/local.strata.desktop/Update`, checked by the shipped update helper, and offered in the sidebar as "Update to <version>". It installs by itself the next time the person quits: the helper waits for the app to close, verifies the build again, swaps the app and keeps one backup of the previous version. The result is written to `~/Library/Logs/QueryDeck/update.log`, and a failed install is retried on the next quit. Choosing Install on quit does the same and shows a message at the end. Unsigned preview builds cannot update, so people on one must install a signed release once. The helper refuses builds that are not newer, are not signed by the same Developer ID team, or have been altered.
- Windows updates: the same check shows "Update to <version>" and opens the releases page to download the new copy.
- The check sends only a standard HTTPS request with a `QueryDeck/<version>` user agent. It sends no connection, query or usage data. Development builds never check.

## macOS

For local development, quit the app and run `./package.sh`. This assembles and verifies an ad hoc bundle before replacing the local build. It keeps one prior development copy under `target/querydeck-previous.app`. A developer build cannot authenticate an external upgrade. The first Developer ID release must be obtained independently from a trusted source.

For a release on a signing host, set `QUERYDECK_SIGN_IDENTITY` to the existing Developer ID Application identity and run the same script. It requests a timestamp and uses hardened runtime. The output is a versioned bundle in target. Notarization, stapling and Gatekeeper validation are separate release steps. Keep the identifier `local.strata.desktop` and the existing WebView origin stable across versions. Test a migration with disposable profiles on each supported architecture before distribution.

At launch a packaged macOS build checks for `QueryDeck Update.app` in the folder containing the running app. Discovery runs in the background and never contacts a release feed. A verified newer build displays a sidebar button. Clicking it opens an update review. The app checks the displayed version again before native confirmation. A missing candidate leaves the button hidden. About and updates shows verification errors. Development builds cannot install these updates.

To update a signed installation manually, choose Check local update and select a separate newer QueryDeck app. The helper checks the signature, Developer ID team, bundle identifier, architecture and stable numeric version. If you choose Install after quit, save scripts, finish transactions and quit within two minutes. QueryDeck never forces a quit. Leave the selected app in place until you receive the result. The helper verifies the selected version again after staging, checks for a running copy, and moves the previous app to a hidden backup directory alongside the installation. The user must have write access to the installation folder. The app does not ask for administrator privileges.

The same checks can be run manually. With the installed app closed, omit `--check` to apply the verified update.

```sh
/bin/bash "/Applications/QueryDeck.app/Contents/Resources/update.sh" \
  "/Applications/QueryDeck.app" "$HOME/Downloads/QueryDeck.app" --check
```

If the replacement rename fails, the helper attempts to restore the previous app. For manual recovery after interruption, quit all copies, inspect the matching `.querydeck-update.*/Previous.app`, verify its signature and retain the failed copy separately before restoring the backup. A leftover `.querydeck-updating` directory prevents simultaneous updates. Confirm no updater is running and recover any interrupted move before clearing a stale empty lock. A backup covers the application only. It cannot undo database changes.

## Windows x64

Target Windows 10 build 19041 or later with an existing WebView2 runtime, Windows App Installer, the MSVC x64 Rust target and build tools, Windows SDK, Node.js and cached project dependencies. Use a developer shell. Run `npm test` then `npm run build` and `cargo build --offline --locked --target x86_64-pc-windows-msvc --release --bin querydeck` for the standalone executable. The window uses the Windows title bar and native controls. WebView2 data is kept under the user's local app data in QueryDeck/WebView2. Test profile migration separately if switching between a standalone exe and packaged MSIX.

For MSIX packaging, set `QUERYDECK_PUBLISHER` to the existing certificate subject and `QUERYDECK_CERT_SHA1` to its thumbprint. The thumbprint selects the certificate. Signing uses SHA-256. Run `npm run package:windows` from a Windows x64 developer shell with MakeAppx and SignTool available. The script builds, packages, signs and verifies the MSIX in a unique target/msix-* directory. Use the same trusted publisher and package identity for every upgrade. Package version 1.major.minor.patch maps app 0.4.0 to 1.0.4.0. This targets direct distribution.

Open a newer signed MSIX through Windows App Installer for a manual upgrade. For opt-in update discovery, a release owner can supply `QUERYDECK_RELEASE_URL` as an HTTPS directory ending in a slash at packaging time. The script generates an App Installer file alongside the MSIX. Both need to be hosted at that location, with the versioned MSIX in place before the App Installer file changes. Only installations through that feed use its daily on-launch check. Windows controls deployment timing and can update packaged desktop applications silently. No feed was activated here. See [Microsoft's App Installer documentation](https://learn.microsoft.com/en-us/windows/msix/app-installer/auto-update-and-repair--overview) and [OnLaunch behavior](https://learn.microsoft.com/en-us/uwp/schemas/appinstallerschema/element-onlaunch).

## Release verification still required

- Run the Windows build and launch the standalone and MSIX copies on a disposable Windows profile. Confirm startup, window sizing, Ctrl+Enter, native file dialogs, editing, CSV export and profile persistence across restarts.
- Test two signed versions on each OS. Exercise upgrade, wrong signer, altered package, downgrade, interrupted install, in-use application and recovery. Confirm no lost saved connections or unintended SQL execution.
- Repeat PostgreSQL and MySQL TLS checks on Windows against disposable servers. The existing disposable server launcher is for Homebrew on macOS. No hosted database compatibility is established by these tests.
