import React, { useState } from "react";
import { Copy, ChevronUp, ChevronDown } from "lucide-react";
import { Modal, Icon } from "./shared";
import { describeValue } from "./valueView.mjs";
import "./cellTools.css";
import { contained } from "./Boundary";

// Read-only. Editing stays with the grid's inline editor, which checks the
// row's key and original value before writing.
// Alt+Up/Down, or the arrows in the footer, step to the same column in the
// row above or below without closing.
function ValueViewerDialog({ column, value, copy, close, position, step }) {
  const info = describeValue(value);
  // JSON shows formatted unless turned off, which then holds while stepping.
  const [raw, setRaw] = useState(false);
  const formatted = !raw;
  const shown = formatted && info.json ? info.json : value;
  return (
    <Modal title={column} close={close}>
      <div
        className="value-viewer"
        onKeyDown={(e) => {
          const d = { ArrowUp: -1, ArrowDown: 1 }[e.key];
          if (!d || !e.altKey || !step) return;
          e.preventDefault();
          step(d);
        }}
      >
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
                    onChange={(e) => setRaw(!e.target.checked)}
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
          {position && (
            <span className="value-step">
              <Icon
                label="Previous row"
                title="Previous row · Alt ↑"
                glyph={ChevronUp}
                disabled={position.row <= 1}
                onClick={() => step(-1)}
              />
              <Icon
                label="Next row"
                title="Next row · Alt ↓"
                glyph={ChevronDown}
                disabled={position.row >= position.of}
                onClick={() => step(1)}
              />
              <small>
                Row {position.row.toLocaleString()} of{" "}
                {position.of.toLocaleString()}
              </small>
            </span>
          )}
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
export const ValueViewer = contained(ValueViewerDialog, "dialog");
