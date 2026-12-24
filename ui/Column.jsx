import React, { useState } from "react";
import { Modal } from "./shared";
import { call } from "./ipc";
import { contained } from "./Boundary";

function ColumnDialog({ tab, connection, from, close, refresh }) {
  const [name, setName] = useState(from ?? "");
  const [type, setType] = useState("text");
  const [preview, review] = useState(null);
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const rename = from != null;
  const title = rename ? "Rename column" : "Add column";
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const change = rename
      ? { kind: "rename", from, name }
      : { kind: "add", name, type };
    const args = { db: tab.db, table: tab.table, change };
    fail("");
    wait(true);
    try {
      if (!preview) {
        const { data } = await call("previewcolumn", args);
        if (!data.sql.startsWith("ALTER TABLE " + tab.grid.target + " "))
          throw Error("The target changed. Refresh the table first.");
        review(data);
      } else {
        await call("applycolumn", { ...args, preview });
        close();
        await refresh(change);
      }
    } catch (e) {
      fail(e.message);
      review(null);
    } finally {
      wait(false);
    }
  }
  return (
    <Modal
      title={preview ? "Review column change" : title}
      close={() => {
        if (!busy) close();
      }}
    >
      <form className="review" onSubmit={submit}>
        <div className="destination">
          {connection} · {tab.grid.target}
        </div>
        {preview ? (
          <>
            <pre tabIndex={0}>{preview.sql}</pre>
            <p>{preview.warning}</p>
          </>
        ) : (
          <>
            <label>
              {rename ? "New name" : "Column name"}
              <input
                autoFocus
                required
                value={name}
                disabled={busy}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            {!rename && (
              <label>
                Type
                <select
                  value={type}
                  disabled={busy}
                  onChange={(e) => setType(e.target.value)}
                >
                  {["text", "integer", "real", "date", "boolean"].map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <footer>
          <button type="button" disabled={busy} onClick={close}>
            Cancel
          </button>
          {preview && (
            <button type="button" disabled={busy} onClick={() => review(null)}>
              Back
            </button>
          )}
          <button
            className="primary"
            disabled={busy || !name.trim() || name === from}
          >
            {busy ? "Working…" : preview ? "Apply change" : "Preview SQL"}
          </button>
        </footer>
      </form>
    </Modal>
  );
}

export function EditTable({ target, fields, choose }) {
  const [index, select] = useState("");
  return (
    <Modal title="Edit table" close={() => choose(null)}>
      <div className="review">
        <div className="destination">{target}</div>
        <label>
          Column to rename
          <select value={index} onChange={(e) => select(e.target.value)}>
            <option value="">Choose a column…</option>
            {fields.map(([name, type], i) => (
              <option value={i} key={name}>
                {name} · {type}
              </option>
            ))}
          </select>
        </label>
        <footer>
          <button onClick={() => choose({})}>Add column</button>
          <button
            disabled={index === ""}
            className="primary"
            onClick={() => choose({ from: fields[index][0] })}
          >
            Rename column
          </button>
        </footer>
      </div>
    </Modal>
  );
}
export const Column = contained(ColumnDialog, "dialog");
