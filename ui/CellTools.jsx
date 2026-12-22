import React, { useEffect, useState } from "react";
import {
  Copy,
  Eye,
  Braces,
  Code2,
  Rows3,
  CopyPlus,
  Trash2,
} from "lucide-react";
import { ContextMenu } from "./ContextMenu";
import { Icon } from "./shared";
import { formats, render, parseRow, toTsv } from "./copyFormats.mjs";
import { isBinary } from "./rows.mjs";
import { ValueViewer } from "./ValueViewer";
import "./cellTools.css";

const glyphs = { tsv: Rows3, json: Braces, insert: Code2 };
const plural = (n) => n.toLocaleString() + (n === 1 ? " row" : " rows");

function useCopy(error) {
  const [notice, setNotice] = useState(null);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 2500);
    return () => clearTimeout(timer);
  }, [notice]);
  async function copy(text, what) {
    try {
      await navigator.clipboard.writeText(text);
      setNotice("Copied " + what);
    } catch {
      error("Could not copy. Clipboard access is unavailable.");
    }
  }
  return { notice, copy };
}

// Right-click a result cell to view its value or copy it or its row.
function unsafeRow(row) {
  return row.some(
    (v) => isBinary(v) || v?.includes("\uFFFD") || v?.includes("\0"),
  );
}

export function useCellTools({
  rows,
  columns,
  engine,
  target,
  error,
  table,
  picked,
  select,
  selectAll,
  clear,
  change,
}) {
  const [menu, setMenu] = useState(null);
  const [viewing, view] = useState(null);
  const { notice, copy } = useCopy(error);
  // Highlighted text and open editors keep the normal text copy.
  function copiesRows(e) {
    return (
      picked.length > 0 &&
      !e.target.closest(".editing") &&
      window.getSelection()?.isCollapsed !== false
    );
  }
  function activeRow(e) {
    return (
      picked.length === 1 &&
      !e.target.closest(".editing") &&
      !!e.target.closest("tbody") &&
      rows[e.target.closest("tr")?.sectionRowIndex] === picked[0]
    );
  }
  function onCopy(e) {
    if (!copiesRows(e)) return;
    e.preventDefault();
    e.clipboardData.setData("text/plain", toTsv(columns, picked));
  }
  function onPaste(e) {
    if (!change || !activeRow(e)) return;
    e.preventDefault();
    try {
      const pasted = parseRow(columns, e.clipboardData.getData("text/plain"));
      if (unsafeRow(pasted))
        throw Error("Cannot paste binary or lossy values.");
      change({ pasted });
    } catch (err) {
      error(err.message);
    }
  }
  function onKeyDown(e) {
    if (e.target.closest(".editing")) return;
    if (e.key === "Escape") clear();
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey) {
      const key = e.key.toLowerCase();
      if (key === "a") {
        e.preventDefault();
        window.getSelection()?.removeAllRanges();
        selectAll();
      }
      // The native Copy command can stay disabled without selected text, so
      // handle the shortcut here. onCopy still serves the Edit menu.
      if (key === "c" && copiesRows(e)) {
        e.preventDefault();
        copy(toTsv(columns, picked), plural(picked.length));
      }
    }
    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))
      onContextMenu(e);
  }
  function onContextMenu(e) {
    const cell = e.target.closest("td");
    const row = rows[cell?.parentElement.sectionRowIndex];
    const index = (cell?.cellIndex ?? 0) - 1;
    if (!row || cell.closest(".editing") || index >= columns.length) return;
    e.preventDefault();
    // Keep a selection of several rows when the click lands inside it.
    const several = picked.length > 1 && picked.includes(row);
    if (!several && (table || index < 0 || picked.length)) select(row);
    cell.focus({ preventScroll: true });
    const rect = cell.getBoundingClientRect();
    setMenu({
      x: e.clientX || rect.left,
      y: e.clientY || rect.bottom,
      row,
      copyRows: several ? picked : [row],
      column: index < 0 ? "Row " + cell.textContent : columns[index],
      hasCell: index >= 0,
      value: row[index],
    });
  }
  function act(kind) {
    setMenu(null);
    change({ kind, row: menu.row });
  }
  function copyMenuRows(format) {
    const { copyRows } = menu;
    setMenu(null);
    try {
      copy(
        render(format, { columns, rows: copyRows, engine, target }),
        plural(copyRows.length),
      );
    } catch (e) {
      error(e.message);
    }
  }
  const element = (
    <>
      {menu && (
        <ContextMenu
          target={menu}
          name={menu.column}
          className="cell-menu"
          close={() => setMenu(null)}
        >
          <small title={menu.column}>{menu.column}</small>
          {menu.hasCell && (
            <>
              <button
                onClick={() => {
                  setMenu(null);
                  view(menu);
                }}
              >
                <Eye />
                View value
              </button>
              <button
                disabled={menu.value === null}
                onClick={() => {
                  setMenu(null);
                  copy(menu.value, "value");
                }}
              >
                <Copy />
                Copy value
              </button>
            </>
          )}
          {formats.map(({ id, label }) => {
            const Glyph = glyphs[id];
            const { length } = menu.copyRows;
            const what = length === 1 ? "row" : plural(length);
            return (
              <button key={id} onClick={() => copyMenuRows(id)}>
                <Glyph />
                Copy {what}
                {id === "tsv" ? "" : " as " + label}
              </button>
            );
          })}
          {change &&
            menu.copyRows.length === 1 &&
            (unsafeRow(menu.row) ? (
              <small>Use manual SQL for binary or lossy values.</small>
            ) : (
              <>
                <button onClick={() => act("duplicate")}>
                  <CopyPlus />
                  Duplicate row
                </button>
                <button className="danger" onClick={() => act("delete")}>
                  <Trash2 />
                  Delete row
                </button>
              </>
            ))}
        </ContextMenu>
      )}
      {viewing && (
        <ValueViewer
          column={viewing.column}
          value={viewing.value}
          copy={copy}
          close={() => view(null)}
        />
      )}
      {notice && (
        <div className="copy-notice" role="status">
          {notice}
        </div>
      )}
    </>
  );
  return { onContextMenu, onCopy, onPaste, onKeyDown, element, copy };
}

// Copies the selected rows, or every row shown by the filter and sort.
export function CopyRows({
  columns,
  rows,
  engine,
  target,
  copy,
  error,
  disabled,
  selected,
}) {
  const [menu, setMenu] = useState(null);
  function choose(format) {
    setMenu(null);
    try {
      copy(
        render(format, { columns, rows, engine, target }),
        plural(rows.length),
      );
    } catch (e) {
      error(e.message);
    }
  }
  return (
    <>
      <Icon
        label="Copy rows"
        glyph={Copy}
        disabled={disabled || !rows.length}
        aria-haspopup="menu"
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          setMenu({ x: rect.left, y: rect.bottom + 4 });
        }}
      />
      {menu && (
        <ContextMenu
          target={menu}
          name="Copy rows"
          className="cell-menu"
          close={() => setMenu(null)}
        >
          <small>
            Copy {plural(rows.length)}
            {selected && " (selected)"}
          </small>
          {formats.map(({ id, label }) => {
            const Glyph = glyphs[id];
            return (
              <button key={id} onClick={() => choose(id)}>
                <Glyph />
                As {label}
              </button>
            );
          })}
        </ContextMenu>
      )}
    </>
  );
}
