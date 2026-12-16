import React, { useEffect, useState } from "react";
import { Copy, Eye, Braces, Code2, Rows3 } from "lucide-react";
import { ContextMenu } from "./ContextMenu";
import { Icon } from "./shared";
import { formats, render } from "./copyFormats.mjs";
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
// Handlers live on the table body so rows need no extra props.
export function useCellTools({ rows, columns, engine, target, error }) {
  const [menu, setMenu] = useState(null);
  const [viewing, view] = useState(null);
  const { notice, copy } = useCopy(error);
  function onContextMenu(e) {
    const cell = e.target.closest("td");
    const row = rows[cell?.parentElement.sectionRowIndex];
    const index = (cell?.cellIndex ?? 0) - 1;
    if (!row || index < 0 || index >= columns.length) return;
    e.preventDefault();
    const rect = cell.getBoundingClientRect();
    setMenu({
      x: e.clientX || rect.left,
      y: e.clientY || rect.bottom,
      row,
      column: columns[index],
      value: row[index],
    });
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
          {formats.map(({ id, label }) => {
            const Glyph = glyphs[id];
            return (
              <button key={id} onClick={() => copyRow(id)}>
                <Glyph />
                Copy row as {label}
              </button>
            );
          })}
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
  return { onContextMenu, element, copy };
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
        aria-haspopup="dialog"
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
