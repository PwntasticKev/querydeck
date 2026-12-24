import React, { useState } from "react";
import { FolderOpen, Save } from "lucide-react";
import { Modal } from "./shared";
import { call } from "./ipc";
import { contained } from "./Boundary";
function FilesDialog({ tab, profile, close, opened, saved }) {
  const [error, fail] = useState("");
  const [busy, wait] = useState(false);
  async function choose(save) {
    wait(true);
    try {
      const { data } = save
        ? await call("savescript", { sql: tab.sql })
        : await call("openscript");
      if (data) {
        if (save) saved(data.name);
        else opened(data);
        close();
      }
    } catch (e) {
      fail(e.message);
    } finally {
      wait(false);
    }
  }
  return (
    <Modal
      title="SQL files"
      close={() => {
        if (!busy) close();
      }}
    >
      <p>
        Open a script in a new tab on {profile.name}. Nothing runs until you
        choose Run query.
      </p>
      <p>
        Save writes the entire editor to a local file, including any sensitive
        text.
      </p>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <footer>
        <button disabled={busy || !tab.sql} onClick={() => choose(true)}>
          <Save size={15} />
          Save as…
        </button>
        <button
          className="primary"
          disabled={busy}
          onClick={() => choose(false)}
        >
          <FolderOpen size={15} />
          Open script…
        </button>
      </footer>
    </Modal>
  );
}
export const Files = contained(FilesDialog, "dialog");
