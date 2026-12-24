import React, { useState } from "react";
import { Modal } from "./shared";
import { viewLabel } from "./TableView";
import { exportFormats, repeatable } from "./exports.mjs";
import { saved, save } from "./ipc";
import "./exports.css";
import "./review.css";
import { contained } from "./Boundary";

// Export choices for a table, or for a query result when `sql` is given.
// `part` saves the rows already loaded as CSV; `all` streams every row, which
// `blocked` turns off with the reason.
function ExportTableDialog({
  name,
  connection,
  browse,
  sql,
  loaded,
  truncated,
  blocked,
  part,
  all,
  close,
}) {
  const [format, choose] = useState(() => {
    const last = saved("exportFormat", "csv");
    return exportFormats.some((f) => f.id === last) ? last : "csv";
  });
  const query = sql !== undefined;
  const repeat = !query || repeatable(sql);
  return (
    <Modal title="Export data" close={close}>
      <div className="review">
        <div className="destination">
          {connection} · {name}
        </div>
        {!query && (
          <small>
            Table export · {browse ? viewLabel(browse) : "All rows"}
          </small>
        )}
        <fieldset className="export-formats" disabled={!repeat}>
          <legend>Format</legend>
          {exportFormats.map(({ id, label }) => (
            <label key={id}>
              <input
                type="radio"
                name="export-format"
                checked={format === id}
                onChange={() => choose(id)}
              />
              {label}
            </label>
          ))}
        </fieldset>
        {repeat && (
          <small>{exportFormats.find((f) => f.id === format).note}</small>
        )}
        {blocked ? (
          <p>{blocked}</p>
        ) : !query ? (
          <p>
            Export table reads every matching row in database order and ignores
            page search and header sorting. The connection is busy until it
            finishes.
          </p>
        ) : repeat ? (
          <p>
            <strong>Full export runs this SELECT again</strong> and writes every
            row, so the file can differ from the grid if the data has changed.
            Grid filters, sorting and edits do not apply. The connection is busy
            until it finishes.
          </p>
        ) : (
          <p>
            A full export would run this SQL again. That is only offered for one
            plain SELECT without comments, writes, locks or unrecognized
            function calls, so only the loaded rows can be exported.
          </p>
        )}
        {part && (
          <small>
            {query ? "Loaded rows are" : "This page is"} saved as CSV:{" "}
            {loaded.toLocaleString()} {loaded === 1 ? "row" : "rows"} after the
            grid's filter and sort.
            {query && truncated && " The result has more rows than are loaded."}
          </small>
        )}
        <footer>
          {part && (
            <button onClick={part}>
              {query ? "Export loaded rows" : "Export page"}
            </button>
          )}
          <button
            className="primary"
            disabled={!repeat || !!blocked}
            onClick={() => {
              save("exportFormat", format);
              all(format);
            }}
          >
            {query ? "Export full result" : "Export table"}
          </button>
        </footer>
      </div>
    </Modal>
  );
}
export const ExportTable = contained(ExportTableDialog, "dialog");
