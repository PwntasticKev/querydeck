import React from "react";
import { Modal } from "./shared";
import { viewLabel } from "./TableView";
import { contained } from "./Boundary";

function ExportTableDialog({ tab, connection, count, page, all, close }) {
  return (
    <Modal title="Export CSV" close={close}>
      <div className="review">
        <div className="destination">
          {connection} · {tab.table}
        </div>
        <p>
          Export the {count} matching rows on this page, or read every matching
          row from the database.
        </p>
        <small>
          Table export · {tab.browse ? viewLabel(tab.browse) : "All rows"}
        </small>
        <p>
          Page search and header sorting apply only to this page. A table export
          uses this connection until it finishes.
        </p>
        <small>
          Table CSV uses display values for binary data and prefixes potential
          spreadsheet formulas with an apostrophe.
        </small>
        <footer>
          <button onClick={page}>Export page</button>
          <button className="primary" onClick={all}>
            Export table
          </button>
        </footer>
      </div>
    </Modal>
  );
}
export const ExportTable = contained(ExportTableDialog, "dialog");
