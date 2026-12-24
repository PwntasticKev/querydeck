import React, { useState } from "react";
import { ContextMenu } from "./ContextMenu";
import { Modal } from "./shared";
import { ExportTable } from "./ExportTable";
import { call } from "./ipc";
import { querySql, destructiveSql, javaClass } from "./relationSql.mjs";
import { csvDraft, maxBytes } from "./importTable.mjs";
import {
  Table2,
  Columns3,
  TableProperties,
  SquareTerminal,
  Copy,
  Pin,
  PinOff,
  FileCode2,
  FileOutput,
  FileInput,
  Download,
  Braces,
  Eraser,
  Trash2,
  CopyPlus,
  PencilLine,
} from "lucide-react";
import "./relationMenu.css";

async function copyText(load) {
  // WebKit needs clipboard.write to start in the original click event.
  if (window.ClipboardItem && navigator.clipboard?.write) {
    const blob = load().then(
      (text) => new Blob([text], { type: "text/plain" }),
    );
    await Promise.all([
      blob,
      navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]),
    ]);
  } else {
    const text = await load();
    if (!navigator.clipboard) throw Error("Clipboard access is unavailable.");
    await navigator.clipboard.writeText(text);
  }
}

export function RelationMenu({
  target,
  close,
  open,
  engine,
  connection,
  lock,
  pinned,
  pin,
  startExport,
}) {
  const { db, name, kind } = target;
  const table = kind === "table";
  const [busy, wait] = useState(false);
  const [message, fail] = useState("");
  const [preview, show] = useState(null);
  const request = async (op) => (await call(op, { db, table: name })).data;
  const source = async () =>
    (await call("relationtarget", { db, table: name, view: !table })).data;
  const script = async () => (await request("tablescript")).sql;
  async function structure() {
    const data = await request("details");
    if (!data.ddl)
      throw Error(data.ddlError || "No table definition available.");
    return data.reconstructed
      ? "-- Reconstructed PostgreSQL DDL. Review dependencies, sequences and privileges.\n" +
          data.ddl
      : data.ddl;
  }
  async function perform(action) {
    wait(true);
    fail("");
    try {
      const result = await action();
      if (result?.preview) show(result.preview);
      else close();
    } catch (e) {
      fail(e.message || "Could not complete the table action.");
    } finally {
      wait(false);
    }
  }
  function draft(sql, title) {
    open(db, null, null, sql, title);
  }
  async function prepare(action) {
    const { target } = await source();
    draft(
      action === "query"
        ? querySql(name, engine, target)
        : destructiveSql(name, engine, action, target),
    );
  }
  async function importFile(file) {
    if (file.size > maxBytes)
      throw Error("Choose a UTF-8 CSV or SQL file up to 4 MiB.");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      await file.arrayBuffer(),
    );
    if (!text.trim() || text.includes("\0"))
      throw Error("Choose a nonempty UTF-8 text file.");
    if (/\.sql$/i.test(file.name)) return draft(text, file.name);
    if (!/\.csv$/i.test(file.name)) throw Error("Choose a CSV or SQL file.");
    draft(csvDraft(text, name, engine, await source()));
  }
  const dismiss = () => {
    if (!busy) close();
  };
  if (preview?.export)
    return (
      <ExportTable
        name={name}
        connection={connection}
        close={close}
        all={(format) => {
          close();
          startExport({
            db,
            name,
            format,
            request: ["exporttable", { table: name, target: preview.export }],
          });
        }}
      />
    );
  if (preview)
    return (
      <Modal
        title={preview.java ? "Java class" : "Import data"}
        close={dismiss}
      >
        <div className="review relation-preview">
          <div className="destination">{name}</div>
          {preview.java ? (
            <pre tabIndex={0}>{preview.java}</pre>
          ) : (
            <>
              <p>
                CSV headers must match the table columns. Empty fields become
                null. Quoted empty fields stay empty.
              </p>
              <p>
                SQL files open as written and may target other tables. Review
                the editor before running either import.
              </p>
              <input
                aria-label="Choose CSV or SQL file"
                type="file"
                accept=".csv,.sql"
                disabled={busy}
                onChange={(e) => {
                  const file = e.target.files[0];
                  e.target.value = "";
                  if (file) perform(() => importFile(file));
                }}
              />
            </>
          )}
          {message && (
            <p role="alert" className="error">
              {message}
            </p>
          )}
          <footer>
            <button disabled={busy} onClick={close}>
              Cancel
            </button>
            {preview.java && (
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  perform(() => copyText(async () => preview.java))
                }
              >
                Copy class
              </button>
            )}
          </footer>
        </div>
      </Modal>
    );
  const go = (view) => open(db, name, kind, "", undefined, view);
  const item = (Glyph, label, action, title) => (
    <button disabled={busy} title={title} onClick={() => perform(action)}>
      <Glyph />
      {label}
    </button>
  );
  // Changes stay in the menu, turned off, with the reason in their tooltip.
  const change = (Glyph, label, action, title) => (
    <button
      disabled={busy || !!lock}
      title={lock || title}
      onClick={() => perform(action)}
    >
      <Glyph />
      {label}
    </button>
  );
  return (
    <ContextMenu
      name={name}
      target={target}
      close={dismiss}
      className="relation-menu"
    >
      <small title={name}>{name}</small>
      {item(Table2, "Open data", () => go("data"))}
      {item(
        Columns3,
        "Open structure",
        () => go("structure"),
        "View and edit columns",
      )}
      {table && change(TableProperties, "Edit table…", () => go("edit"))}
      {item(
        PencilLine,
        "Edit query",
        () => prepare("query"),
        "Open a SELECT in a new editor",
      )}
      {item(SquareTerminal, "Query columns", () => go("project"))}
      {item(pinned ? PinOff : Pin, pinned ? "Unpin" : "Pin", pin)}
      <hr />
      {item(Copy, "Copy name", () => copyText(async () => name))}
      {item(
        FileCode2,
        table ? "Copy table structure" : "Copy view structure",
        () => copyText(structure),
      )}
      {table &&
        item(CopyPlus, "Copy structure and data", () => copyText(script))}
      {item(Braces, "Generate Java class", async () => ({
        preview: { java: javaClass(name, (await source()).fields) },
      }))}
      <hr />
      {table &&
        change(FileInput, "Import data…", () => ({
          preview: { import: true },
        }))}
      {item(FileOutput, "Export as SQL…", async () => {
        await call("savescript", {
          sql: await (table ? script() : structure()),
        });
      })}
      {table &&
        item(
          Download,
          "Export data…",
          async () => ({ preview: { export: (await source()).target } }),
          "Export all rows as CSV, JSON or SQL",
        )}
      {table && (
        <div className="table-danger">
          <hr />
          {change(
            Eraser,
            "Truncate table…",
            () => prepare("truncate"),
            "Review SQL to remove all rows",
          )}
          {change(
            Trash2,
            "Delete table…",
            () => prepare("drop"),
            "Review SQL to drop this table",
          )}
        </div>
      )}
      {busy && <small role="status">Working…</small>}
      {message && (
        <p className="error" role="alert">
          {message}
        </p>
      )}
    </ContextMenu>
  );
}
