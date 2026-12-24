import React, { useEffect, useState } from "react";
import {
  Copy,
  Eye,
  Braces,
  Code2,
  Rows3,
  CopyPlus,
  Trash2,
  Table,
  Brackets,
  FileSpreadsheet,
  Hash,
  SquareCode,
  Filter,
  FilterX,
} from "lucide-react";
import { ContextMenu } from "./ContextMenu";
import { Icon } from "./shared";
import { mod } from "./Preferences";
import {
  formats,
  render,
  parseRow,
  toTsv,
  toCondition,
} from "./copyFormats.mjs";
import { isBinary } from "./rows.mjs";
import { columnOf } from "./columnWindow.mjs";
import { prettyJson } from "./valueView.mjs";
import { ValueViewer } from "./ValueViewer";
import {
  bounds,
  cellCount,
  inRange,
  rangeTsv,
  rangeValues,
  inList,
} from "./cellRange.mjs";
import "./cellTools.css";

const glyphs = {
  tsv: Rows3,
  csv: FileSpreadsheet,
  markdown: Hash,
  json: Braces,
  insert: Code2,
};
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
  range,
  hidden,
  clearRange,
  search,
  filterTo,
  exactFilter,
  select,
  selectAll,
  selectCells,
  clear,
  change,
}) {
  const [menu, setMenu] = useState(null);
  const [viewing, view] = useState(null);
  const { notice, copy } = useCopy(error);
  const cells = cellCount(range, hidden);
  // A block of cells copies as itself. Text highlighted inside one cell
  // and open editors keep the normal text copy.
  function copiesCells(e) {
    return (
      cells > 0 &&
      !e.target.closest(".editing") &&
      window.getSelection()?.isCollapsed !== false
    );
  }
  const cellWord = (n) => n.toLocaleString() + (n === 1 ? " cell" : " cells");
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
    if (copiesCells(e)) {
      e.preventDefault();
      e.clipboardData.setData(
        "text/plain",
        rangeTsv(range, columns, rows, { hidden }),
      );
      return;
    }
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
      if (key === "f" && search) {
        e.preventDefault();
        search();
      }
      if (key === "a") {
        e.preventDefault();
        window.getSelection()?.removeAllRanges();
        // From a cell select every cell, like a spreadsheet. From a row
        // number or heading select every row.
        if (selectCells && e.target.closest("td")?.cellIndex > 0) selectCells();
        else selectAll();
      }
      // The native Copy command can stay disabled without selected text, so
      // handle the shortcut here. onCopy still serves the Edit menu.
      if (key === "c" && copiesCells(e)) {
        e.preventDefault();
        copy(rangeTsv(range, columns, rows, { hidden }), cellWord(cells));
      } else if (key === "c" && copiesRows(e)) {
        e.preventDefault();
        copy(toTsv(columns, picked), plural(picked.length));
      }
    }
    // Ctrl/⌘+Shift+C copies a block with its headings. Row copies always
    // carry them.
    if (
      (e.metaKey || e.ctrlKey) &&
      e.shiftKey &&
      !e.altKey &&
      e.key.toLowerCase() === "c" &&
      copiesCells(e)
    ) {
      e.preventDefault();
      copy(
        rangeTsv(range, columns, rows, { headers: true, hidden }),
        cellWord(cells) + " with headings",
      );
    }
    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10"))
      onContextMenu(e);
  }
  function onContextMenu(e) {
    const cell = e.target.closest("td");
    const row = rows[cell?.parentElement.sectionRowIndex];
    const index = cell ? columnOf(cell) : -1;
    if (!row || cell.closest(".editing") || !(index < columns.length)) return;
    e.preventDefault();
    const r = cell.parentElement.sectionRowIndex;
    // Inside a block of cells, act on the block. Outside it, drop the block.
    const block = cells > 1 && index >= 0 && inRange(range, r, index);
    if (range && !block) clearRange();
    // Keep a selection of several rows when the click lands inside it.
    const several = picked.length > 1 && picked.includes(row);
    if (!block && !several && (table || index < 0 || picked.length))
      select(row);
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
      r,
      index,
      json: index >= 0 ? prettyJson(row[index]) : null,
      block,
      blockColumn: block ? blockColumn() : null,
    });
  }
  function copyCondition(column, values) {
    setMenu(null);
    try {
      copy(toCondition(column, values, engine), "condition");
    } catch (err) {
      error(err.message);
    }
  }
  // A block one column wide can become a condition on that column.
  function blockColumn() {
    const b = bounds(range);
    const shown = [];
    for (let i = b.left; i <= b.right; i++) if (!hidden?.has(i)) shown.push(i);
    return shown.length === 1 ? columns[shown[0]] : null;
  }
  function blockValues() {
    return rangeValues(range, rows, hidden).flat();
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
          <small title={menu.column}>
            {menu.block ? cellWord(cells) + " selected" : menu.column}
          </small>
          {menu.block && (
            <>
              <button
                onClick={() => {
                  setMenu(null);
                  copy(
                    rangeTsv(range, columns, rows, { hidden }),
                    cellWord(cells),
                  );
                }}
              >
                <Copy />
                Copy {cellWord(cells)}
              </button>
              <button
                onClick={() => {
                  setMenu(null);
                  copy(
                    rangeTsv(range, columns, rows, { headers: true, hidden }),
                    cellWord(cells) + " with headings",
                  );
                }}
              >
                <Table />
                Copy with headings
                <kbd>{mod} Shift C</kbd>
              </button>
              <button
                onClick={() => {
                  setMenu(null);
                  try {
                    copy(
                      inList(rangeValues(range, rows, hidden).flat(), engine),
                      "IN list",
                    );
                  } catch (err) {
                    error(err.message);
                  }
                }}
              >
                <Brackets />
                Copy as IN list
              </button>
              {menu.blockColumn !== null && (
                <button
                  onClick={() => copyCondition(menu.blockColumn, blockValues())}
                >
                  <SquareCode />
                  Copy as WHERE condition
                </button>
              )}
              <hr />
            </>
          )}
          {menu.hasCell && (
            <>
              <button
                onClick={() => {
                  setMenu(null);
                  view({ r: menu.r, c: menu.index });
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
              {menu.json && (
                <button
                  onClick={() => {
                    setMenu(null);
                    copy(menu.json, "formatted JSON");
                  }}
                >
                  <Braces />
                  Copy as formatted JSON
                </button>
              )}
              {!menu.block && (
                <button
                  disabled={isBinary(menu.value)}
                  onClick={() => copyCondition(menu.column, [menu.value])}
                >
                  <SquareCode />
                  Copy as WHERE condition
                </button>
              )}
              {!menu.block &&
                filterTo &&
                (exactFilter || menu.value !== null) && (
                  <button
                    disabled={isBinary(menu.value)}
                    onClick={() => {
                      setMenu(null);
                      filterTo(menu.column, menu.value);
                    }}
                  >
                    <Filter />
                    {!exactFilter
                      ? "Filter rows containing this"
                      : menu.value === null
                        ? "Show rows where it is null"
                        : "Filter table to this value"}
                  </button>
                )}
              {!menu.block && filterTo && exactFilter && (
                <button
                  disabled={isBinary(menu.value)}
                  onClick={() => {
                    setMenu(null);
                    filterTo(menu.column, menu.value, true);
                  }}
                >
                  <FilterX />
                  {menu.value === null
                    ? "Hide rows where it is null"
                    : "Exclude this value"}
                </button>
              )}
              <hr />
            </>
          )}
          {!menu.block &&
            formats.map(({ id, label }) => {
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
            !menu.block &&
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
      {viewing && rows[viewing.r] && (
        <ValueViewer
          column={columns[viewing.c]}
          value={rows[viewing.r][viewing.c]}
          position={{ row: viewing.r + 1, of: rows.length }}
          step={(d) => {
            const r = viewing.r + d;
            if (!rows[r]) return;
            view({ ...viewing, r });
            // Keep the grid on the row being read.
            select?.(rows[r]);
            document
              .querySelector(".grid tbody")
              ?.rows[r]?.scrollIntoView({ block: "nearest" });
          }}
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
  // Cells that can't be edited open the value viewer on double-click.
  function onDoubleClick(e) {
    const cell = e.target.closest("td");
    if (!cell || cell.closest(".editing")) return;
    if (cell.matches("[data-editable], .row-number")) return;
    const row = rows[cell.parentElement.sectionRowIndex];
    const index = columnOf(cell);
    if (!row || !(index >= 0 && index < columns.length)) return;
    window.getSelection()?.removeAllRanges();
    view({ r: cell.parentElement.sectionRowIndex, c: index });
  }
  return {
    onContextMenu,
    onCopy,
    onPaste,
    onKeyDown,
    onDoubleClick,
    element,
    copy,
  };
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
