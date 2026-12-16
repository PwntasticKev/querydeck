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
  selected,
  select,
  change,
}) {
  const [menu, setMenu] = useState(null);
  const [viewing, view] = useState(null);
  const { notice, copy } = useCopy(error);
  function activeRow(e) {
    return (
      selected &&
      !e.target.closest(".editing") &&
      rows[e.target.closest("tr")?.sectionRowIndex] === selected
    );
  }
  function onCopy(e) {
    if (!activeRow(e) || !window.getSelection()?.isCollapsed) return;
    e.preventDefault();
    e.clipboardData.setData("text/plain", toTsv(columns, [selected]));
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
    if (e.key === "Escape") select(null);
    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))
      onContextMenu(e);
  }
  function onContextMenu(e) {
    const cell = e.target.closest("td");
    const row = rows[cell?.parentElement.sectionRowIndex];
    const index = (cell?.cellIndex ?? 0) - 1;
    if (
      !row ||
      cell.closest(".editing") ||
      (index < 0 && !select) ||
      index >= columns.length
    )
      return;
    e.preventDefault();
    if (select) {
      select(row);
      cell.focus({ preventScroll: true });
    }
    const rect = cell.getBoundingClientRect();
    setMenu({
      x: e.clientX || rect.left,
      y: e.clientY || rect.bottom,
      row,
      column: index < 0 ? "Row " + cell.textContent : columns[index],
      hasCell: index >= 0,
      value: row[index],
    });
  }
  function act(kind) {
    setMenu(null);
    change({ kind, row: menu.row });
  }
  function copyRow(format) {
    const { row } = menu;
    setMenu(null);
    try {
      copy(render(format, { columns, rows: [row], engine, target }), "1 row");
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
          {select && (
            <button onClick={() => copyRow("tsv")}>
              <Copy />
              Copy row
            </button>
          )}
          {formats.map(({ id, label }) => {
            if (select && id === "tsv") return null;
            const Glyph = glyphs[id];
            return (
              <button key={id} onClick={() => copyRow(id)}>
                <Glyph />
                Copy row as {label}
              </button>
            );
          })}
          {change &&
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

// Copies every row currently shown by the grid's filter and sort.
export function CopyRows({
  columns,
  rows,
  engine,
  target,
  copy,
  error,
  disabled,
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
          <small>Copy {plural(rows.length)}</small>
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
