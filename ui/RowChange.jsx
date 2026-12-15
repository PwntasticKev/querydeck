import React, { useState } from "react";
import { Copy, Trash2 } from "lucide-react";
import { Modal } from "./shared";
import { call } from "./ipc";
import { isBinary } from "./rows.mjs";
import "./actions.css";

const titles = {
  insert: "Insert row",
  duplicate: "Duplicate row",
  delete: "Delete row",
  choose: "Row actions",
};

function RowFields({ entries, update, busy }) {
  return (
    <div className="row-fields">
      {entries.map(({ name, mode, value, copy }, i) => (
        <div key={name}>
          <span>{name}</span>
          <select
            disabled={busy}
            aria-label={"Mode for " + name}
            value={mode}
            onChange={(e) => update(i, { mode: e.target.value })}
          >
            {copy ? (
              <option value="copy">Copy</option>
            ) : (
              <option value="default">Default</option>
            )}
            <option value="value">Value</option>
            <option value="null">Null</option>
          </select>
          {mode === "copy" && (
            <span title={value ?? "null"} className="copy-value">
              {value === null ? "null" : JSON.stringify(value)}
            </span>
          )}
          {mode === "value" && (
            <textarea
              disabled={busy}
              aria-label={"Value for " + name}
              rows={1}
              value={value ?? ""}
              onChange={(e) => update(i, { value: e.target.value })}
            />
          )}
        </div>
      ))}
    </div>
  );
}
export function RowChange({ tab, connection, row, close, reload }) {
  const { grid, db, table, fields } = tab;
  const [kind, choose] = useState(row ? "choose" : "insert");
  const [entries, setEntries] = useState(() =>
    grid.columns.map((name, i) => {
      const copy =
        row && fields.some(([n, , key]) => n === name && key !== "1");
      return {
        name,
        copy,
        mode: copy ? "copy" : "default",
        value: copy ? row[i] : "",
      };
    }),
  );
  const [review, setReview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const original = row ? grid.columns.map((name, i) => [name, row[i]]) : [];
  const unsafe = row?.some(
    (v) => isBinary(v) || v?.includes("�") || v?.includes("\0"),
  );
  const keys = fields.filter(([, , pk]) => pk === "1");
  function update(i, patch) {
    setEntries((prev) =>
      prev.map((entry, j) => (i === j ? { ...entry, ...patch } : entry)),
    );
    fail("");
  }
  async function preview() {
    const values =
      kind === "delete"
        ? []
        : entries
            .filter((e) => e.mode === "value" || e.mode === "null")
            .map((e) => [e.name, e.mode === "null" ? null : (e.value ?? "")]);
    const change = { kind, target: grid.target, fields, values, original };
    setBusy(true);
    fail("");
    try {
      const { data } = await call("previewrow", { db, table, change });
      setReview({ change, preview: data });
    } catch (e) {
      fail(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function confirm() {
    if (!review || busy) return;
    setBusy(true);
    fail("");
    try {
      await call("applyrow", { db, table, ...review });
    } catch (e) {
      setReview(null);
      fail(e.message);
      setBusy(false);
      return;
    }
    close();
    await reload();
  }
  const cancel = () => {
    if (!busy) close();
  };
  return (
    <Modal title={titles[kind]} close={cancel}>
      <div className="review row-change">
        <div className="destination">
          {connection} · {grid.target}
        </div>
        {row && (
          <small>
            {keys
              .map(
                ([name]) =>
                  name +
                  " = " +
                  JSON.stringify(row[grid.columns.indexOf(name)]),
              )
              .join(" · ")}
          </small>
        )}
        {kind === "choose" ? (
          <>
            {unsafe && <p>Use manual SQL for binary or lossy values.</p>}
            <footer>
              <button onClick={cancel}>Cancel</button>
              <div className="spacer" />
              <button
                disabled={unsafe || !keys.length}
                className="danger"
                onClick={() => choose("delete")}
              >
                <Trash2 size={15} />
                Delete row
              </button>
              <button
                disabled={unsafe || !keys.length}
                onClick={() => choose("duplicate")}
              >
                <Copy size={15} />
                Duplicate row
              </button>
            </footer>
          </>
        ) : (
          <>
            {review ? (
              <>
                <pre tabIndex={0}>{review.preview.sql}</pre>
                <small>Bound values in statement order</small>
                <pre tabIndex={0}>
                  {JSON.stringify(review.preview.params, null, 2)}
                </pre>
                <p role="note">
                  {review.preview.warning}{" "}
                  {kind === "delete"
                    ? "Cascades can remove related records."
                    : "Defaults and triggers can change stored values."}
                </p>
              </>
            ) : kind === "delete" ? (
              <>
                <p>Review the original values before deleting this row.</p>
                <pre>
                  {JSON.stringify(Object.fromEntries(original), null, 2)}
                </pre>
              </>
            ) : (
              <>
                <small>
                  Default omits the column. An empty value and null are
                  distinct.
                  {kind === "duplicate"
                    ? " Primary keys are omitted unless you set them."
                    : ""}
                </small>
                <RowFields busy={busy} entries={entries} update={update} />
              </>
            )}
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            <footer>
              <button disabled={busy} onClick={cancel}>
                Cancel
              </button>
              <div className="spacer" />
              {review ? (
                <>
                  <button disabled={busy} onClick={() => setReview(null)}>
                    Back
                  </button>
                  <button
                    disabled={busy}
                    className={kind === "delete" ? "danger" : "primary"}
                    onClick={confirm}
                  >
                    Confirm {kind}
                  </button>
                </>
              ) : (
                <button className="primary" disabled={busy} onClick={preview}>
                  Preview SQL
                </button>
              )}
            </footer>
          </>
        )}
      </div>
    </Modal>
  );
}
