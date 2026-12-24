import React, { useState } from "react";
import { Modal } from "./shared";
import { Mark } from "./Brand";
import { windows } from "./engines.mjs";
import { call } from "./ipc";
import { version } from "../package.json";
import { contained } from "./Boundary";

function UpdatesDialog({ close, updateInfo, installed }) {
  const [result, show] = useState({
    message: updateInfo.message,
    error: updateInfo.error,
  });
  const [busy, setBusy] = useState(false);
  async function check(staged) {
    setBusy(true);
    show({});
    try {
      const { data } = await (staged
        ? call("applyupdate", { version: updateInfo.version })
        : call("checkupdate"));
      if (data) {
        show({ message: data });
        installed(data);
      }
    } catch (error) {
      show({ error: error.message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="About and updates"
      close={() => {
        if (!busy) close();
      }}
    >
      <section className="release">
        <div>
          <Mark size={44} />
          QueryDeck{" "}
          <small>
            Version {version} · {windows ? "Windows" : "macOS"}
          </small>
        </div>
        {updateInfo.version && windows ? (
          <p>
            QueryDeck {updateInfo.version} is available. Download it from the
            releases page and replace your current copy.
          </p>
        ) : updateInfo.version ? (
          <p>
            QueryDeck {updateInfo.version} is downloaded and verified. It
            installs by itself the next time you quit. Use the button below to
            also see a message when it finishes.
          </p>
        ) : windows ? (
          <p>
            Open a newer signed QueryDeck MSIX in Windows App Installer to
            update. If you installed through an App Installer feed, Windows
            checks that feed for updates.
          </p>
        ) : (
          <p>
            Choose a local QueryDeck app to check its version and Developer ID.
            Signed releases ask before installing. Development builds require a
            new local build.
          </p>
        )}
        <p>
          Save your SQL files and finish open transactions before quitting.
          Updates keep saved connection profiles.
        </p>
        <p>
          Release builds check GitHub for a newer version at launch and every
          six hours. The check sends no data about your connections or queries.
        </p>
        {result.error && (
          <p className="error" role="alert">
            {result.error}
          </p>
        )}
        {result.message && <p role="status">{result.message}</p>}
      </section>
      <footer>
        <button disabled={busy} onClick={close}>
          Done
        </button>
        {updateInfo.version && !windows && (
          <button disabled={busy} onClick={() => check(false)}>
            Choose another app
          </button>
        )}
        {windows && updateInfo.version && (
          <button
            className="primary"
            disabled={busy}
            onClick={() =>
              call("openreleases").catch((e) => show({ error: e.message }))
            }
          >
            Open download page
          </button>
        )}
        {!windows && !result.message && (
          <button
            className="primary"
            disabled={busy}
            onClick={() => check(!!updateInfo.version)}
          >
            {busy
              ? "Verifying…"
              : updateInfo.version
                ? "Install on quit"
                : "Check local update"}
          </button>
        )}
      </footer>
    </Modal>
  );
}
export const Updates = contained(UpdatesDialog, "dialog");
