import React, { useState } from "react";
import { Copy } from "lucide-react";
import { Modal } from "./shared";
import { describeValue } from "./valueView.mjs";
import "./cellTools.css";

// Read-only. Editing stays with the grid's inline editor, which checks the
// row's key and original value before writing.
export function ValueViewer({ column, value, copy, close }) {
  const info = describeValue(value);
  const [formatted, setFormatted] = useState(info.kind === "json");
  const shown = formatted && info.json ? info.json : value;
  return (
    <Modal title={column} close={close}>
      <div className="value-viewer">
        {info.kind === "null" ? (
          <p>
            <i className="null">null</i> SQL NULL, no value stored.
          </p>
        ) : info.kind === "binary" ? (
          <p>
            {value}. Binary contents are not loaded into the grid. Query the
            column with a hex or base64 function to inspect it.
          </p>
        ) : (
          <>
            <div className="value-meta">
              <span>
                {info.length.toLocaleString()}{" "}
                {info.length === 1 ? "character" : "characters"}
                {info.lines > 1 && " · " + info.lines + " lines"}
              </span>
              {info.json && (
                <label>
                  <input
                    type="checkbox"
                    checked={formatted}
                    onChange={(e) => setFormatted(e.target.checked)}
                  />
                  Format JSON
                </label>
              )}
            </div>
            <pre tabIndex={0} aria-label={"Value of " + column}>
              {shown}
            </pre>
          </>
        )}
        <footer>
          <button type="button" onClick={close}>
            Close
          </button>
          {info.kind !== "null" && info.kind !== "binary" && (
            <button
              type="button"
              className="primary"
              onClick={() => copy(shown, "value")}
            >
              <Copy size={14} />
              Copy
            </button>
          )}
        </footer>
      </div>
    </Modal>
  );
}
