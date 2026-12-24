import React, { useState } from "react";
import { KeyRound } from "lucide-react";
import { Modal } from "./shared";
import { selectionSql } from "./tableTools.mjs";
import "./queryColumns.css";
import { contained } from "./Boundary";

function QueryColumnsDialog({ grid, fields, engine, connection, close, open }) {
  const [selected, setSelected] = useState(grid.columns);
  const [filter, search] = useState("");
  const selection = new Set(selected);
  const shown = grid.columns.filter((name) =>
    name.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const metadata = new Map(
    fields.map(([name, type, pk]) => [name, { type, pk }]),
  );
  function toggle(name) {
    setSelected((current) =>
      current.includes(name)
        ? current.filter((n) => n !== name)
        : [...current, name],
    );
  }
  let sql, error;
  if (selected.length) {
    try {
      sql = selectionSql(
        engine,
        grid.target,
        grid.columns.filter((name) => selection.has(name)),
      );
    } catch (e) {
      error = e.message;
    }
  }
  return (
    <Modal title="Query columns" close={close}>
      <div className="review projection">
        <div className="destination">
          {connection} · {grid.target}
        </div>
        <div className="column-search">
          <input
            type="search"
            autoFocus
            aria-label="Find columns"
            placeholder="Find columns…"
            value={filter}
            onChange={(e) => search(e.target.value)}
          />
          <button onClick={() => setSelected(grid.columns)}>All</button>
          <button onClick={() => setSelected([])}>None</button>
        </div>
        <div className="projection-list">
          {shown.map((name) => (
            <label key={name}>
              <input
                type="checkbox"
                aria-label={name}
                checked={selection.has(name)}
                onChange={() => toggle(name)}
              />
              <span>{name}</span>
              {metadata.get(name)?.pk === "1" && (
                <KeyRound size={13} aria-label="Primary key" />
              )}
              <small>{metadata.get(name)?.type}</small>
            </label>
          ))}
          {!shown.length && <p>No matching columns</p>}
        </div>
        {error ? (
          <p role="alert">{error}</p>
        ) : sql ? (
          <pre tabIndex={0}>{sql}</pre>
        ) : (
          <p>Choose at least one column.</p>
        )}
        <small>
          Opens a new SQL tab without running it. Edit rows in the table tab.
        </small>
        <footer>
          <span>
            {selected.length} of {grid.columns.length} selected
          </span>
          <div className="spacer" />
          <button onClick={close}>Cancel</button>
          <button className="primary" disabled={!sql} onClick={() => open(sql)}>
            Open in editor
          </button>
        </footer>
      </div>
    </Modal>
  );
}
export const QueryColumns = contained(QueryColumnsDialog, "dialog");
