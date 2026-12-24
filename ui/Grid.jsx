import React, {
  useState,
  useRef,
  useMemo,
  useEffect,
  useLayoutEffect,
} from "react";
import {
  SquareTerminal,
  ListFilter,
  ArrowUp,
  ArrowDown,
  ChevronRight,
  ChevronLeft,
  KeyRound,
  Hash,
  CalendarDays,
  CaseSensitive,
  RefreshCw,
  Download,
  Search,
  Table2,
  Workflow,
  CheckCircle2,
  X,
  LockKeyhole,
  Columns3,
  PenLine,
  Plus,
  ListChecks,
  Play,
  LoaderCircle,
  Inbox,
  SearchX,
  FilterX,
  CircleAlert,
  Copy,
  TextCursorInput,
  Pencil,
  SquareCode,
  ArrowLeftToLine,
  EyeOff,
} from "lucide-react";
import { Preferences, shortcut, mod } from "./Preferences";
import { call, saved as setting, save } from "./ipc";
import { layoutKey, readLayout, writeLayout } from "./gridLayout.mjs";
import { Icon, EmptyState, workspaceScale } from "./shared";
import { QueryColumns } from "./QueryColumns";
import { RowChange } from "./RowChange";
import { TableView, viewLabel } from "./TableView";
import { ExportTable } from "./ExportTable";
import { Column, EditTable } from "./Column";
import { Inline, EditTools, Discarded, useCellEditor } from "./Inline";
import {
  filterRows,
  sortRows,
  restoreSort,
  keyPairs,
  keysEditable,
  isBinary,
} from "./rows.mjs";
import { noRows, pickRow, allRows, pickedRows } from "./rowSelection.mjs";
import {
  startRange,
  extendRange,
  bounds,
  cellCount,
  moveFocus,
  rangeValues,
  summarize,
  blockSize,
} from "./cellRange.mjs";
import { useCellDrag } from "./cellDrag";
import { useColumnWindow } from "./useColumnWindow";
import { columnOf, cellIn } from "./columnWindow.mjs";
import { HeaderMenu } from "./HeaderMenu";
import { Tally } from "./Tally";
import { useStableHandlers } from "./stable";
import { EditorView } from "@codemirror/view";
import { errorSpot } from "./errorSpot.mjs";
import { ContextMenu, menuPosition } from "./ContextMenu";
import { sqlName } from "./copyFormats.mjs";
import { pageSize } from "./tableTools.mjs";
import { PageNumber } from "./PageNumber";
import { useCellTools, CopyRows } from "./CellTools";
import { StructureDetails } from "./StructureDetails";
const none = [];
const MIN_WIDTH = 48;
const numberLike = /^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const MAX_FIT = 900;
// Hidden columns and dragged widths, as rules scoped to one grid. Cells
// keep their DOM position, so cellIndex math stays the same.
function columnRules(id, hidden, sized) {
  const cells = (i) => `#${id} > * > tr > :nth-child(${i + 2})`;
  const rules = [];
  if (hidden.size)
    rules.push([...hidden].map(cells).join(",") + "{display:none}");
  for (const [i, px] of sized)
    rules.push(
      `${cells(i)}{width:${px}px;min-width:${px}px;max-width:${px}px}`,
    );
  return rules.join("\n");
}
// Props for one row's slice of the cell rectangle. Rows outside it get
// none, so memoized rows skip re-rendering while the block moves.
function rowSpan(box, index) {
  if (!box || index < box.top || index > box.bottom) return null;
  return {
    spanLeft: box.left,
    spanRight: box.right,
    spanTop: index === box.top,
    spanBottom: index === box.bottom,
  };
}
function typeIcon(name, rows, i, keys) {
  if (keys.includes(name)) return KeyRound;
  const v = rows.find((row) => row[i] != null)?.[i];
  if (/^-?\d+(\.\d+)?$/.test(v)) return Hash;
  if (/^\d{4}-\d\d-\d\d/.test(v)) return CalendarDays;
  return CaseSensitive;
}
// `doubleClick` tabs select on click, so editing needs a second one.
function renderCell(
  index,
  name,
  value,
  edit,
  keyDown,
  doubleClick,
  range,
  num,
  colIndex,
) {
  const status =
    name === "status" && ["active", "pending", "inactive"].includes(value);
  return (
    <td
      key={index}
      className={num ? (range ? range + " num" : "num") : range}
      tabIndex={-1}
      aria-colindex={colIndex}
      data-editable={edit ? "" : undefined}
      title={
        edit
          ? (doubleClick ? "Double-click to edit · " : "Click to edit · ") +
            (value ?? "null")
          : (value ?? "null")
      }
      onClick={doubleClick ? undefined : edit}
      onDoubleClick={doubleClick ? edit : undefined}
      onKeyDown={edit ? keyDown : undefined}
    >
      {value === null ? (
        <i className="null">null</i>
      ) : status ? (
        <span className={"state " + value}>
          <i />
          {value}
        </span>
      ) : (
        oneLine(value)
      )}
    </td>
  );
}
// Rows stay one line high. A multi-line value shows its first line and how
// many more there are; the tooltip and the value viewer have all of it.
function oneLine(value) {
  if (typeof value !== "string") return value;
  const at = value.search(/\r?\n/);
  if (at < 0) return value;
  const more = value.slice(at).split(/\r?\n/).length - 1;
  return (
    <>
      {value.slice(0, at)}
      <span className="more-lines">
        +{more} {more === 1 ? "line" : "lines"}
      </span>
    </>
  );
}
const Row = React.memo(function Row({
  row,
  number,
  columns,
  keys,
  editable,
  alter,
  begin,
  editor,
  rename,
  select,
  selected,
  doubleClick,
  numeric = none,
  spanLeft = -1,
  spanRight = -2,
  spanTop,
  spanBottom,
  mounted,
}) {
  const pairs = keyPairs(row, columns, keys);
  const keysOk = editable && keysEditable(pairs);
  const editing = editor?.draft.column;
  // Share handlers across cells.
  function edit(event) {
    // A modified click extends the row selection instead.
    if (event.shiftKey || event.metaKey || event.ctrlKey) return;
    const cell = event.currentTarget;
    const index = columnOf(cell);
    begin(cell, row, columns[index], row[index], pairs);
  }
  function keyDown(event) {
    if (event.key === "Enter") {
      event.preventDefault();
      edit(event);
    }
  }
  return (
    <tr
      aria-selected={select ? selected : undefined}
      onMouseDown={
        select
          ? (e) => {
              // Extending rows must not select the text between them.
              if (e.shiftKey && !e.target.closest(".editing"))
                e.preventDefault();
            }
          : undefined
      }
      onClick={
        select
          ? (e) => {
              const cell = e.target.closest("td");
              const extend = e.shiftKey || e.metaKey || e.ctrlKey;
              if (
                !cell ||
                cell.matches(".editing") ||
                (!extend && window.getSelection()?.isCollapsed === false) ||
                (!extend && !doubleClick && cell.matches("[data-editable]"))
              )
                return;
              cell.focus({ preventScroll: true });
              select(row, e);
            }
          : undefined
      }
    >
      {select ? (
        <td
          role="button"
          tabIndex={-1}
          aria-colindex={mounted ? 1 : undefined}
          className="row-number"
          title="Select row · Shift-click for a range · Right-click for actions"
          aria-label={"Select row " + number}
          onKeyDown={(e) => {
            if ((e.key === "Enter" || e.key === " ") && !e.repeat) {
              e.preventDefault();
              select(row, e);
            }
          }}
        >
          {number}
        </td>
      ) : (
        <td>{number}</td>
      )}
      {(mounted ?? row).map((entry, at) => {
        if (mounted && entry < 0)
          return (
            <td
              key={"gap" + at}
              className="column-gap"
              colSpan={-entry}
              aria-hidden="true"
            />
          );
        const i = mounted ? entry : at;
        const value = row[i];
        const colIndex = mounted ? i + 2 : undefined;
        const column = columns[i];
        if (editor && column === editing)
          return <Inline key={i} editor={editor} colIndex={colIndex} />;
        const canEdit = keysOk && !keys.includes(column) && !isBinary(value);
        const range =
          i >= spanLeft && i <= spanRight
            ? "in-range" +
              (spanTop ? " top" : "") +
              (spanBottom ? " bottom" : "") +
              (i === spanLeft ? " left" : "") +
              (i === spanRight ? " right" : "")
            : undefined;
        return renderCell(
          i,
          column,
          value,
          canEdit ? edit : null,
          keyDown,
          doubleClick,
          range,
          numeric[i],
          colIndex,
        );
      })}
      {alter && (
        <td>
          <button
            aria-label={"Rename " + row[0]}
            onClick={() => rename({ from: row[0] })}
          >
            <PenLine size={13} />
            Rename
          </button>
        </td>
      )}
    </tr>
  );
});
// What failed, the database's own message, and the way back to the SQL:
// copy it, or select the part the message points at in the editor.
function QueryError({ message, title, sql, copy }) {
  const spot = errorSpot(message, sql);
  function show() {
    const node = document.querySelector(".editor .cm-editor");
    const editor = node && EditorView.findFromDOM(node);
    if (!editor || editor.state.doc.toString() !== sql) return;
    editor.dispatch({
      selection: { anchor: spot.from, head: spot.to },
      effects: EditorView.scrollIntoView(spot.from, { y: "center" }),
    });
    editor.focus();
  }
  return (
    <div className="error query-error" role="alert">
      <header>
        <CircleAlert size={16} aria-hidden="true" />
        <strong>{title}</strong>
        <div className="spacer" />
        {spot && (
          <button
            onClick={show}
            title={"Select " + spot.token + " in the editor"}
          >
            <TextCursorInput size={14} />
            Show in editor
          </button>
        )}
        <button onClick={() => copy(message, "error")}>
          <Copy size={14} />
          Copy error
        </button>
      </header>
      <pre>{message}</pre>
    </div>
  );
}

// Copy a column's name, type or definition from the Structure view, or
// rename it when the table can be altered.
function FieldMenu({
  row: [name, type],
  rows,
  x,
  y,
  engine,
  copy,
  rename,
  close,
}) {
  const definition = ([n, t]) => sqlName(n, engine) + (t ? " " + t : "");
  const act = (fn) => () => {
    close();
    fn();
  };
  return (
    <ContextMenu
      target={{ x, y }}
      name={name}
      className="cell-menu"
      close={close}
    >
      <small title={name}>{name}</small>
      <button onClick={act(() => copy(name, "column name"))}>
        <Copy />
        Copy column name
      </button>
      <button disabled={!type} onClick={act(() => copy(type, "type"))}>
        <CaseSensitive />
        Copy type
      </button>
      <button onClick={act(() => copy(definition([name, type]), "definition"))}>
        <SquareCode />
        Copy as definition
      </button>
      <hr />
      <button
        onClick={act(() =>
          copy(
            rows.map((r) => sqlName(r[0], engine)).join(", "),
            rows.length + " column names",
          ),
        )}
      >
        <Columns3 />
        Copy all column names
      </button>
      <button
        title="One per line, ready for a CREATE TABLE"
        onClick={act(() =>
          copy(rows.map(definition).join(",\n"), rows.length + " definitions"),
        )}
      >
        <ListChecks />
        Copy all definitions
      </button>
      {rename && (
        <>
          <hr />
          <button onClick={act(rename)}>
            <Pencil />
            Rename column…
          </button>
        </>
      )}
    </ContextMenu>
  );
}

function Results({
  tab,
  load,
  error,
  engine,
  connection,
  lock = "",
  offline = false,
  onSchema,
  patchResult,
  openDraft,
  startExport,
}) {
  const { focusEditable } = useStableHandlers({ focusEditable: stepEditable });
  const editor = useCellEditor({ tab, load, patchResult, focusEditable });
  const { keys: shortcuts } = React.useContext(Preferences);
  const [chooseExport, choose] = useState(false);
  const [action, setAction] = useState(null);
  const [view, setView] = useState(false);
  const [project, setProject] = useState(() => !!tab.gridView.current?.project);
  const [column, setColumn] = useState(() =>
    tab.gridView.current?.edit ? { choose: true } : null,
  );
  const [saved] = useState(() => tab.gridView.current);
  // Hidden by name, so a reload or another page keeps them hidden.
  // Tables remember their layout between sessions; query results don't,
  // since their columns change with the SQL.
  const remembered = tab.table ? layoutKey(tab.db, tab.table) : null;
  const [stored] = useState(() =>
    remembered ? readLayout(setting("gridLayout", {}), remembered) : null,
  );
  const [hiddenNames, setHidden] = useState(
    () => new Set(saved?.hidden ?? stored?.hidden ?? []),
  );
  // Column widths in pixels by name. Unset columns size themselves.
  const [widths, setWidths] = useState(
    () => saved?.widths ?? stored?.widths ?? {},
  );
  const firstLayout = useRef(true);
  // A column drag changes widths on every pointer move. Write the layout
  // once the drag settles (or the grid closes), not on every frame.
  const pendingLayout = useRef(null);
  useEffect(() => {
    if (firstLayout.current) return void (firstLayout.current = false);
    if (!remembered) return;
    const write = () => {
      pendingLayout.current = null;
      save(
        "gridLayout",
        writeLayout(setting("gridLayout", {}), remembered, {
          widths,
          hidden: [...hiddenNames],
        }),
      );
    };
    pendingLayout.current = write;
    const timer = setTimeout(write, 250);
    return () => clearTimeout(timer);
  }, [remembered, widths, hiddenNames]);
  useEffect(() => () => pendingLayout.current?.(), []);
  function setWidth(name, px) {
    setWidths((prev) => {
      const next = { ...prev };
      if (px === null) delete next[name];
      else next[name] = Math.round(px);
      return next;
    });
  }
  const [requestedPage, setPage] = useState(saved?.page ?? 0);
  const scroll = useRef(null);
  // Loading a page makes the rows inert, which drops keyboard focus. Track
  // the last focused cell and return to it once the rows are live again.
  const lastCell = useRef(null);
  // One cell at a time is the grid's Tab stop (a roving tabindex): Tab
  // enters the grid once and the next Tab leaves it, while the arrow keys
  // move between cells. The stop follows focus.
  function rememberCell(e) {
    const td = e.target.closest?.("td");
    if (!td) return;
    lastCell.current = [td.parentElement.sectionRowIndex, columnOf(td)];
    if (td.tabIndex !== 0) {
      for (const stop of td.closest("tbody").querySelectorAll('[tabindex="0"]'))
        stop.tabIndex = -1;
      td.tabIndex = 0;
    }
  }
  // Rows re-render and pages change, so make sure some cell is still the
  // stop: the last one used if it is shown, otherwise the first row.
  useLayoutEffect(() => {
    const body = scroll.current?.querySelector("tbody");
    if (!body || body.querySelector('[tabindex="0"]')) return;
    const at = lastCell.current;
    const last = at && cellIn(body.rows[at[0]], at[1]);
    const cell = last?.matches("[tabindex]")
      ? last
      : body.querySelector("td[tabindex]");
    if (cell) cell.tabIndex = 0;
  });
  // Focus by page row and result column. A column a wide result left out of
  // the page is mounted first.
  function focusCell(r, c, options) {
    windowed.mount(c);
    cellIn(scroll.current?.querySelector("tbody")?.rows[r], c)?.focus(options);
  }
  // Moves `step` editable cells on from a cell, row by row. Stays put when
  // there is none that way.
  function stepEditable(r, c, step) {
    const canEdit = (r, c) => {
      const row = displayed[r];
      return (
        editable &&
        row &&
        keysEditable(keyPairs(row, columns, keys)) &&
        !keys.includes(columns[c]) &&
        !isBinary(row[c])
      );
    };
    const width = shown.length;
    const from = r * width + shown.indexOf(c);
    for (
      let at = from + step;
      step && at >= 0 && at < displayed.length * width;
      at += step
    ) {
      const next = [Math.floor(at / width), shown[at % width]];
      if (canEdit(...next)) return focusCell(...next);
    }
    if (canEdit(r, c)) focusCell(r, c);
  }
  function refocusGrid(at = lastCell.current) {
    requestAnimationFrame(() => {
      const active = document.activeElement;
      if (active && active !== document.body) return;
      const body = scroll.current?.querySelector("tbody");
      if (at) windowed.mount(at[1]);
      const cell = at
        ? cellIn(body?.rows[at[0]], at[1])
        : body?.querySelector("td[tabindex]");
      (cell ?? body?.querySelector("td[tabindex]"))?.focus({
        preventScroll: true,
      });
    });
  }
  useEffect(() => {
    if (!tab.busy && lastCell.current) refocusGrid();
  }, [tab.busy]);
  function turn(next) {
    setPage(next);
    scroll.current?.scrollTo(0, 0);
  }
  const [filter, find] = useState(saved?.filter ?? null),
    [savedSort, order] = useState(saved?.sort ?? null),
    [schema, show] = useState(saved?.schema ?? false);
  const focusFilter = useRef(false);
  const restore = useRef(saved);
  useLayoutEffect(() => {
    const previous = restore.current;
    restore.current = null;
    scroll.current.scrollTo(previous?.left ?? 0, previous?.top ?? 0);
  }, [tab.offset]);
  useLayoutEffect(() => {
    const node = scroll.current;
    return () => {
      tab.gridView.current = {
        schema,
        filter,
        sort: savedSort,
        page: requestedPage,
        hidden: [...hiddenNames],
        widths,
        top: node.scrollTop,
        left: node.scrollLeft,
      };
    };
  }, [
    tab.gridView,
    schema,
    filter,
    savedSort,
    requestedPage,
    hiddenNames,
    widths,
  ]);
  const { table, fields = none, offset = 0, grid, ms, busy } = tab;
  const keys = useMemo(
    () => fields.filter((r) => r[2] === "1").map((r) => r[0]),
    [fields],
  );
  const unsafeKey =
    engine === "SQLite" &&
    fields.some(
      ([, type, pk]) => pk === "1" && (!type || /blob|^any$/i.test(type)),
    );
  const editable =
    (tab.kind === "table" || !!tab.source) &&
    keys.length > 0 &&
    !schema &&
    !lock &&
    !unsafeKey;
  const structure = useMemo(
    () =>
      schema && {
        columns: ["Column", "Type", "Primary key"],
        rows: fields.map(([n, t, k]) => [n, t, k === "1" ? "Yes" : "No"]),
      },
    [schema, fields],
  );
  const {
    columns = none,
    rows = none,
    affected,
    truncated,
  } = structure || (grid ?? {});
  const sort = useMemo(
    () => restoreSort(columns, savedSort),
    [columns, savedSort],
  );
  // Filtering and sorting run only when the data, filter or sort changes,
  // not on every inline edit keystroke.
  const visible = useMemo(
    () => sortRows(filterRows(rows, filter), sort),
    [rows, filter, sort],
  );
  const glyphs = useMemo(
    () => columns.map((name, i) => typeIcon(name, rows, i, keys)),
    [columns, rows, keys],
  );
  // Numbers line up on the right. Known column types decide; otherwise
  // every non-null value loaded must look like a number.
  const numeric = useMemo(
    () =>
      schema
        ? none
        : columns.map((name, i) => {
            const type = fields.find((f) => f[0] === name)?.[1];
            if (type)
              return (
                /int|real|num|dec|float|double|money|serial/i.test(type) &&
                !/point|interval|\[\]/i.test(type)
              );
            let seen = false;
            for (const row of rows) {
              const v = row[i];
              if (v === null) continue;
              if (!numberLike.test(v)) return false;
              seen = true;
            }
            return seen;
          }),
    [columns, rows, fields, schema],
  );
  const hidden = useMemo(
    () =>
      new Set(
        schema
          ? []
          : columns.flatMap((name, i) => (hiddenNames.has(name) ? [i] : [])),
      ),
    [columns, hiddenNames, schema],
  );
  const shown = useMemo(
    () => columns.flatMap((_, i) => (hidden.has(i) ? [] : [i])),
    [columns, hidden],
  );
  const sized = useMemo(
    () =>
      schema
        ? []
        : columns.flatMap((name, i) =>
            widths[name] ? [[i, widths[name]]] : [],
          ),
    [columns, widths, schema],
  );
  // Drag a heading's right edge. Pointer pixels are divided by the zoom.
  function resizeStart(e, name) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const handle = e.currentTarget;
    const th = handle.parentElement;
    const scale = workspaceScale(th);
    const start = th.getBoundingClientRect().width / scale;
    const x0 = e.clientX;
    handle.setPointerCapture(e.pointerId);
    document.body.classList.add("resizing-column");
    const move = (m) =>
      setWidth(name, Math.max(MIN_WIDTH, start + (m.clientX - x0) / scale));
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      document.body.classList.remove("resizing-column");
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  }
  // F5 or Ctrl/⌘+R reloads a table's page, like the refresh button. Query
  // results never rerun this way, so a write is never repeated.
  const { refreshKey } = useStableHandlers({
    refreshKey(e) {
      const chord = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r";
      if (
        !table ||
        e.defaultPrevented ||
        e.shiftKey ||
        e.altKey ||
        !(chord || (e.key === "F5" && !e.ctrlKey && !e.metaKey)) ||
        document.querySelector("dialog[open], .cell-input")
      )
        return;
      e.preventDefault();
      if (!busy) load(offset);
    },
  });
  useEffect(() => {
    document.addEventListener("keydown", refreshKey);
    return () => document.removeEventListener("keydown", refreshKey);
  }, [refreshKey]);
  // Alt+Left/Right on a heading or cell narrows or widens its column.
  function nudgeColumn(e) {
    if (!e.altKey || e.ctrlKey || e.metaKey) return false;
    const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    const cell = e.target.closest?.("th, td");
    const i = cell ? columnOf(cell) : -1;
    if (!step || !(i >= 0) || e.target.closest(".editing")) return false;
    const name = columns[i];
    if (name === undefined) return false;
    e.preventDefault();
    const th = cellIn(scroll.current?.querySelector("thead tr"), i);
    const now =
      widths[name] ?? th.getBoundingClientRect().width / workspaceScale(th);
    setWidth(name, Math.max(MIN_WIDTH, now + step * (e.shiftKey ? 64 : 16)));
    return true;
  }
  // Fit a column to its widest heading or cell on this page. Measures the
  // content itself, so a column the table stretched can shrink back.
  function fitColumn(i, name) {
    const table = scroll.current?.querySelector("table");
    if (!table) return;
    windowed.mount(i);
    const scale = workspaceScale(table);
    const range = document.createRange();
    let widest = MIN_WIDTH;
    for (const row of table.rows) {
      const cell = cellIn(row, i);
      if (!cell) continue;
      const box = cell.querySelector(":scope > button") ?? cell;
      const style = getComputedStyle(box);
      range.selectNodeContents(box);
      const content = range.getBoundingClientRect().width / scale;
      const pad =
        parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      widest = Math.max(widest, Math.ceil(content + pad) + 2);
    }
    setWidth(name, Math.min(MAX_FIT, widest));
  }
  const tableId = "grid-" + React.useId().replace(/[^\w-]/g, "");
  const page = Math.min(
    requestedPage,
    Math.max(0, Math.ceil(visible.length / pageSize) - 1),
  );
  const start = table ? 0 : page * pageSize;
  const displayed = useMemo(
    () => (table ? visible : visible.slice(start, start + pageSize)),
    [table, visible, start],
  );
  const windowed = useColumnWindow({
    scroll,
    columns,
    shown,
    rows: displayed,
    widths,
    sorted: sort?.i,
    left: saved?.left,
    editing: editor.draft ? columns.indexOf(editor.draft.column) : undefined,
    // The tab stop, and a cell whose text is being selected.
    pins() {
      const node = window.getSelection()?.anchorNode;
      const cell = (node?.closest ? node : node?.parentElement)?.closest(
        ".grid tbody td",
      );
      return [lastCell.current?.[1], cell && columnOf(cell)].filter(
        (c) => c >= 0,
      );
    },
  });
  const { mounted, sizes } = windowed;
  const fullTable = tab.kind === "table" && !schema;
  // A query result can be exported in full only from the SQL that made it.
  const exportable =
    !!grid?.columns?.length &&
    (table ? fullTable && !!grid.target : !!tab.ran && !tab.plan);
  // Only a verified source names a table for SQL INSERT copies.
  const copyTarget =
    tab.kind === "table" || tab.source ? grid?.target : undefined;
  const [selection, setSelection] = useState(noRows);
  // A rectangle of cells, or null. Rows and cells never select at once.
  const [range, setCells] = useState(null);
  useLayoutEffect(() => setSelection(noRows), [grid, schema, filter]);
  useLayoutEffect(
    () => setCells(null),
    [grid, schema, filter, sort, page, offset],
  );
  const picked = useMemo(
    () => pickedRows(selection, visible),
    [selection, visible],
  );
  // Stable, so picking a row re-renders only the rows that changed.
  const { select } = useStableHandlers({
    select(row, e) {
      setCells(null);
      setSelection((prev) =>
        pickRow(prev, visible, row, {
          range: e?.shiftKey,
          toggle: e?.metaKey || e?.ctrlKey,
        }),
      );
    },
  });
  const clear = () => {
    setSelection(noRows);
    setCells(null);
  };
  function chooseCells(next) {
    setSelection(noRows);
    setCells(next);
  }
  const drag = useCellDrag({
    scroll,
    rows: displayed,
    range,
    chooseCells,
    focusCell,
    pickRows(from, to) {
      setCells(null);
      setSelection((prev) =>
        pickRow(
          pickRow(prev, visible, displayed[from]),
          visible,
          displayed[to],
          { range: true },
        ),
      );
    },
  });
  // Arrow keys walk the cells. Shift grows the block from where it started.
  // Arrows walk the cells, Home and End go to the row's ends, Page keys
  // move a screenful, and Ctrl (Cmd) jumps to the edge. Shift grows the
  // block from where it started, like a spreadsheet.
  function arrows(e) {
    const jump = e.ctrlKey || e.metaKey;
    const body = scroll.current?.querySelector("tbody");
    const pageRows = Math.max(
      1,
      Math.floor(
        (scroll.current?.clientHeight ?? 0) /
          (body?.rows[0]?.offsetHeight || 33),
      ) - 1,
    );
    const far = Infinity;
    const steps = {
      ArrowUp: [jump ? -far : -1, 0],
      ArrowDown: [jump ? far : 1, 0],
      ArrowLeft: [0, jump ? -far : -1],
      ArrowRight: [0, jump ? far : 1],
      Home: jump ? [-far, -far] : [0, -far],
      End: jump ? [far, far] : [0, far],
      PageUp: [-pageRows, 0],
      PageDown: [pageRows, 0],
    };
    const step = steps[e.key];
    const cell = e.target.closest?.("tbody td");
    if (!step || !cell || e.altKey) return false;
    if (e.target.closest(".editing")) return false;
    const r = cell.parentElement.sectionRowIndex;
    if (r < 0 || r >= displayed.length || !shown.length) return false;
    e.preventDefault();
    // Row numbers walk up and down; Right steps into the first cell.
    const column = columnOf(cell);
    if (column < 0 && !range && step[1] <= 0) {
      const to = Math.max(0, Math.min(displayed.length - 1, r + step[0]));
      body.rows[to]?.cells[0]?.focus();
      return true;
    }
    const start = column >= 0 ? column : shown[0];
    const here = range ?? startRange([r, start]);
    const next =
      range || column >= 0
        ? moveFocus(here, ...step, displayed.length, shown, e.shiftKey)
        : here;
    chooseCells(next);
    focusCell(...next.focus);
    return true;
  }
  const cellsPicked = cellCount(range, hidden);
  const tally = useMemo(
    () =>
      range && cellCount(range, hidden) > 1
        ? summarize(rangeValues(range, displayed, hidden))
        : null,
    [range, hidden, displayed],
  );
  const selectAll = () => setSelection(allRows(visible));
  const everyRow = picked.length > 0 && picked.length === visible.length;
  const cells = useCellTools({
    table: fullTable,
    select,
    selectAll,
    // Every cell on the page, for Ctrl+A from a cell.
    selectCells: () =>
      displayed.length &&
      columns.length &&
      chooseCells({
        anchor: [0, 0],
        focus: [displayed.length - 1, columns.length - 1],
      }),
    clear,
    picked,
    range,
    hidden,
    clearRange: () => setCells(null),
    search: () => openFilter(),
    filterTo: schema ? null : filterTo,
    // Only the table view can match exactly and match null.
    exactFilter: !!table,
    change:
      fullTable && keys.length && !lock && !editor.draft ? setAction : null,
    rows: displayed,
    columns,
    engine,
    target: copyTarget,
    error,
  });
  const alterable = schema && tab.kind === "table" && grid && !busy;
  const alter = alterable && !lock;
  // Narrow to rows holding a value. Tables filter in the database through
  // the table view, so every page is searched. Results filter loaded rows.
  async function filterTo(column, value, exclude = false) {
    if (table) {
      if (busy) return;
      const message = await applyView({
        target: grid.target,
        filter:
          value === null
            ? { column, op: exclude ? "notnull" : "null", value: "" }
            : { column, op: exclude ? "notequals" : "equals", value },
        sort: tab.browse?.sort,
      });
      if (message) error(message);
      return;
    }
    turn(0);
    find(value ?? "");
  }
  // Opens the row filter, or focuses and selects it when already open.
  function openFilter() {
    focusFilter.current = true;
    if (filter === null) {
      turn(0);
      find("");
    } else
      scroll.current
        ?.closest(".grid")
        ?.querySelector('input[aria-label="Filter rows"]')
        ?.select();
  }
  const [header, setHeader] = useState(null);
  // One selected row reads as its row number, so it is easy to find again.
  function pickedLabel() {
    const i = picked.length === 1 ? displayed.indexOf(picked[0]) : -1;
    return i < 0
      ? picked.length.toLocaleString() + " selected"
      : "row " + (start + i + 1 + offset).toLocaleString() + " selected";
  }
  // Right-click menu on a Structure row: [name, type, primary key].
  const [field, setField] = useState(null);
  const rangeBox = range && bounds(range);
  async function exportFile() {
    const csv = [columns, ...visible]
      .map((row) =>
        row
          .map((v) => (v === null ? "" : '"' + v.replaceAll('"', '""') + '"'))
          .join(","),
      )
      .join("\r\n");
    try {
      await call("export", { csv });
    } catch (e) {
      error(e.message);
    }
  }
  async function applyView(browse) {
    const message = await load(0, true, browse);
    if (!message) {
      turn(0);
      find(null);
      order(null);
    }
    return message;
  }
  function reset() {
    find(null);
    order(null);
    show(!schema);
  }
  return (
    <section className={tab.plan ? "grid plan" : "grid"}>
      {editor.draft ? (
        <EditTools editor={editor} connection={connection} grid={grid} />
      ) : (
        <div className="tools results">
          {table ? (
            <>
              <button
                className={!schema ? "chosen" : ""}
                onClick={() => schema && reset()}
              >
                <Table2 size={15} />
                Data
              </button>
              <button
                className={schema ? "chosen" : ""}
                onClick={() => !schema && reset()}
              >
                <Columns3 size={15} />
                Structure
              </button>
            </>
          ) : (
            <>
              <span className="resultTitle" title={tab.plan ?? undefined}>
                {tab.plan ? (
                  <>
                    <Workflow size={16} />
                    Query plan
                  </>
                ) : (
                  <>
                    <Table2 size={16} />
                    Results
                  </>
                )}
              </span>
              {grid && !tab.error && (
                <span className="duration">
                  <CheckCircle2 size={14} />
                  {ms.toFixed(2)} ms
                </span>
              )}
            </>
          )}
          {alterable && (
            <button
              className="addColumn"
              disabled={!!lock}
              title={lock || undefined}
              onClick={() => setColumn({})}
              aria-label="Add column"
            >
              <Plus size={15} />
              <span className="wide">Add column</span>
            </button>
          )}
          <div className="spacer" />
          {tab.kind === "table" && !!keys.length && !schema && (
            <Icon
              label="Insert row"
              className="icon insert-action"
              glyph={Plus}
              title={lock || "Insert row"}
              disabled={!grid || busy || !!lock}
              onClick={() => setAction({})}
            />
          )}
          {table && !schema && (
            <Icon
              label="Filter and sort table"
              className="icon view-action"
              glyph={ListFilter}
              disabled={!grid || busy}
              onClick={() => setView(true)}
            />
          )}
          {table && (
            <Icon
              label="Query columns"
              className="icon projection-action"
              glyph={SquareTerminal}
              disabled={busy || !grid?.columns?.length}
              onClick={() => setProject(true)}
            />
          )}
          {filter !== null ? (
            <label className="search">
              <input
                aria-label="Filter rows"
                autoFocus={focusFilter.current}
                placeholder={table ? "Find on page…" : "Filter rows…"}
                value={filter}
                onChange={(e) => {
                  turn(0);
                  find(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key !== "Escape") return;
                  // Closing the field removes it; keep the keyboard in the grid.
                  find(null);
                  refocusGrid();
                }}
              />
              <Icon
                label="Clear filter"
                glyph={X}
                onClick={() => {
                  turn(0);
                  find(null);
                  refocusGrid();
                }}
              />
            </label>
          ) : (
            <Icon
              label="Filter rows"
              glyph={Search}
              onClick={() => {
                focusFilter.current = true;
                find("");
              }}
              disabled={!columns.length}
            />
          )}
          {!schema && (
            <CopyRows
              columns={columns}
              rows={picked.length ? picked : visible}
              selected={picked.length > 0}
              engine={engine}
              target={copyTarget}
              copy={cells.copy}
              error={error}
              disabled={busy}
            />
          )}
          {table && (
            <Icon
              label="Refresh rows"
              title={"Refresh rows · F5 or " + mod + " R"}
              glyph={RefreshCw}
              disabled={busy}
              onClick={() => load(offset)}
            />
          )}
          <button
            onClick={exportable ? () => choose(true) : exportFile}
            aria-label={exportable ? "Export data" : undefined}
            disabled={busy || !columns.length}
            title={
              exportable
                ? "Export these rows or everything as CSV, JSON or SQL"
                : table && !schema
                  ? "Export only this page (" + visible.length + " rows) as CSV"
                  : "Export all filtered rows in this result as CSV"
            }
          >
            <Download size={15} />
            <span className="wide">
              {table && !schema && !fullTable ? "Export page" : "Export"}
            </span>
          </button>
        </div>
      )}
      {chooseExport && exportable && (
        <ExportTable
          name={table ?? tab.title}
          connection={connection}
          browse={tab.browse}
          sql={table ? undefined : tab.ran}
          loaded={visible.length}
          truncated={grid.truncated}
          blocked={
            offline &&
            "The connection was lost. Reconnect to export every row." +
              " The rows already loaded can still be saved."
          }
          close={() => choose(false)}
          part={() => {
            choose(false);
            exportFile();
          }}
          all={(format) => {
            choose(false);
            startExport({
              db: tab.db,
              name: table ?? tab.title,
              format,
              request: table
                ? [
                    "exporttable",
                    { table, browse: tab.browse, target: grid.target },
                  ]
                : ["exportquery", { sql: tab.ran, source: tab.source }],
            });
          }}
        />
      )}
      {tab.browse && !schema && (
        <div className="table-view">
          <button
            disabled={!grid || busy}
            onClick={() => setView(true)}
            title={viewLabel(tab.browse)}
          >
            {viewLabel(tab.browse)}
          </button>
          <Icon
            label="Clear table view"
            glyph={X}
            disabled={busy}
            onClick={async () => {
              const message = await applyView(null);
              if (message) error(message);
            }}
          />
        </div>
      )}
      <div className="scroll" ref={scroll}>
        {tab.error ? (
          <QueryError
            message={tab.error}
            title={table ? "Could not load " + table : "Query failed"}
            sql={table ? null : tab.sql}
            copy={cells.copy}
          />
        ) : !grid ? (
          busy ? (
            <EmptyState
              glyph={LoaderCircle}
              tone="busy"
              title={table ? "Loading " + table + "…" : "Running…"}
            />
          ) : (
            <EmptyState glyph={Play} title="No results yet">
              {shortcuts.run || shortcuts.current ? (
                <>
                  {shortcuts.run && (
                    <>
                      <kbd>{shortcut(shortcuts.run)}</kbd> runs the editor
                    </>
                  )}
                  {shortcuts.run && shortcuts.current && " · "}
                  {shortcuts.current && (
                    <>
                      <kbd>{shortcut(shortcuts.current)}</kbd> runs the
                      statement at the caret
                    </>
                  )}
                </>
              ) : (
                "Run a query to see results here."
              )}
            </EmptyState>
          )
        ) : !columns.length ? (
          <EmptyState
            glyph={CheckCircle2}
            tone="ok"
            title="Statement completed"
          >
            {affected.toLocaleString()} {affected === 1 ? "row" : "rows"}{" "}
            affected
            {ms != null && " · " + ms.toFixed(2) + " ms"}
          </EmptyState>
        ) : (
          <>
            {!mounted && (hidden.size > 0 || sized.length > 0) && (
              <style>{columnRules(tableId, hidden, sized)}</style>
            )}
            <table
              id={tableId}
              onCopy={schema ? undefined : cells.onCopy}
              onPaste={fullTable ? cells.onPaste : undefined}
              onKeyDown={
                schema
                  ? undefined
                  : (e) => {
                      if (!nudgeColumn(e) && !arrows(e)) cells.onKeyDown(e);
                    }
              }
              className={
                [mounted && "windowed", drag.active && "selecting-cells"]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
              aria-colcount={mounted ? columns.length + 1 : undefined}
            >
              {mounted && (
                <colgroup>
                  <col
                    style={{
                      width: 30 + 7 * String(start + offset + 100).length,
                    }}
                  />
                  {shown.map((i) => (
                    <col key={i} style={{ width: sizes[i] }} />
                  ))}
                </colgroup>
              )}
              <thead>
                <tr>
                  {schema || !visible.length ? (
                    <th></th>
                  ) : (
                    <th
                      className="select-rows"
                      aria-colindex={mounted ? 1 : undefined}
                    >
                      <button
                        aria-label="Select all rows"
                        aria-pressed={everyRow}
                        title={everyRow ? "Clear selection" : "Select all rows"}
                        disabled={!!busy}
                        onClick={(e) => {
                          // WebKit does not focus a clicked button. Copy
                          // needs focus inside the grid.
                          e.currentTarget.focus();
                          if (everyRow) clear();
                          else selectAll();
                        }}
                      >
                        <ListChecks size={15} />
                      </button>
                    </th>
                  )}
                  {columns.map((name, i) => {
                    const Glyph = glyphs[i];
                    // Narrower results hide columns with a style rule.
                    if (mounted && hidden.has(i)) return null;
                    return (
                      <th
                        key={i}
                        aria-colindex={mounted ? i + 2 : undefined}
                        aria-sort={
                          sort?.i === i
                            ? sort.sign === 1
                              ? "ascending"
                              : "descending"
                            : undefined
                        }
                        className={
                          [
                            rangeBox &&
                              i >= rangeBox.left &&
                              i <= rangeBox.right &&
                              "in-range",
                            numeric[i] && "num",
                          ]
                            .filter(Boolean)
                            .join(" ") || undefined
                        }
                        onContextMenu={
                          schema
                            ? undefined
                            : (e) => {
                                e.preventDefault();
                                setHeader({
                                  i,
                                  name,
                                  x: e.clientX,
                                  y: e.clientY,
                                });
                              }
                        }
                        onKeyDown={
                          schema
                            ? undefined
                            : (e) => {
                                if (
                                  e.key === "ContextMenu" ||
                                  (e.shiftKey && e.key === "F10")
                                ) {
                                  e.preventDefault();
                                  const r =
                                    e.currentTarget.getBoundingClientRect();
                                  setHeader({
                                    i,
                                    name,
                                    x: r.left,
                                    y: r.bottom,
                                  });
                                }
                              }
                        }
                      >
                        <button
                          title={
                            name +
                            (table && !schema
                              ? " · Sort this page"
                              : " · Sort loaded rows")
                          }
                          onClick={() => {
                            turn(0);
                            order(
                              sort?.i === i
                                ? sort.sign === 1
                                  ? { i, name, sign: -1 }
                                  : null
                                : { i, name, sign: 1 },
                            );
                          }}
                        >
                          <Glyph size={15} />
                          <span>{name}</span>
                          {sort?.i === i &&
                            (sort.sign === 1 ? (
                              <ArrowUp size={13} />
                            ) : (
                              <ArrowDown size={13} />
                            ))}
                        </button>
                        {!schema && (
                          <span
                            className="col-resize"
                            role="separator"
                            aria-orientation="vertical"
                            aria-label={"Resize " + name}
                            title="Drag to resize · Double-click to fit · Alt+Left/Right from the keyboard"
                            onPointerDown={(e) => resizeStart(e, name)}
                            onDoubleClick={() => fitColumn(i, name)}
                          />
                        )}
                      </th>
                    );
                  })}
                  {alter && <th aria-label="Column actions" />}
                </tr>
              </thead>
              {/* Keep the old page inert during a load without rebuilding each cell. */}
              <tbody
                inert={!!busy}
                onFocus={rememberCell}
                onContextMenu={
                  schema
                    ? (e) => {
                        const tr = e.target.closest("tbody tr");
                        const row = displayed[tr?.sectionRowIndex];
                        if (row) setField({ row, ...menuPosition(e) });
                      }
                    : cells.onContextMenu
                }
                onKeyDown={
                  schema
                    ? (e) => {
                        if (
                          e.key !== "ContextMenu" &&
                          !(e.shiftKey && e.key === "F10")
                        )
                          return;
                        const tr = e.target.closest("tbody tr");
                        const row = displayed[tr?.sectionRowIndex];
                        if (!row) return;
                        e.preventDefault();
                        const r = e.target.getBoundingClientRect();
                        setField({ row, x: r.left, y: r.bottom });
                      }
                    : undefined
                }
                onMouseDown={schema ? undefined : drag.onMouseDown}
                onClickCapture={schema ? undefined : drag.onClickCapture}
                onDoubleClick={schema ? undefined : cells.onDoubleClick}
              >
                {displayed.map((row, index) => (
                  <Row
                    {...rowSpan(rangeBox, index)}
                    key={index}
                    row={row}
                    number={start + index + 1 + (schema ? 0 : offset)}
                    columns={columns}
                    keys={keys}
                    editable={editable}
                    alter={alter}
                    begin={editor.begin}
                    editor={editor.draft?.row === row ? editor : null}
                    rename={setColumn}
                    select={schema ? null : select}
                    selected={selection.rows.has(row)}
                    doubleClick={fullTable}
                    numeric={numeric}
                    mounted={mounted}
                  />
                ))}
                {alter && (
                  <tr className="structure-create">
                    <td></td>
                    <td colSpan={4}>
                      <button
                        aria-label="Add column at end"
                        onClick={() => setColumn({})}
                      >
                        <Plus size={15} />
                        Add column
                      </button>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            {!visible.length &&
              (filter ? (
                <EmptyState
                  glyph={SearchX}
                  title="No matching rows"
                  action={
                    <button
                      onClick={() => {
                        turn(0);
                        find(null);
                      }}
                    >
                      <X size={14} />
                      Clear filter
                    </button>
                  }
                >
                  Nothing {table ? "on this page " : ""}contains “{filter}”.
                </EmptyState>
              ) : schema ? null : table && offset > 0 ? (
                <EmptyState
                  glyph={Inbox}
                  title="No rows on this page"
                  action={
                    <button disabled={busy} onClick={() => load(0)}>
                      <ArrowLeftToLine size={14} />
                      First page
                    </button>
                  }
                />
              ) : table && tab.browse ? (
                <EmptyState
                  glyph={FilterX}
                  title="No rows match this view"
                  action={
                    <button
                      disabled={busy}
                      onClick={async () => {
                        const message = await applyView(null);
                        if (message) error(message);
                      }}
                    >
                      <X size={14} />
                      Clear table view
                    </button>
                  }
                >
                  {viewLabel(tab.browse)}
                </EmptyState>
              ) : table ? (
                <EmptyState
                  glyph={Inbox}
                  title={table + " is empty"}
                  action={
                    tab.kind === "table" &&
                    !!keys.length &&
                    !lock && (
                      <button
                        className="primary"
                        disabled={busy}
                        onClick={() => setAction({})}
                      >
                        <Plus size={14} />
                        Insert row
                      </button>
                    )
                  }
                >
                  {tab.kind === "table" && keys.length && !lock
                    ? "Add the first row. You review the SQL before it runs."
                    : "There are no rows to show."}
                </EmptyState>
              ) : (
                <EmptyState glyph={Inbox} title="No rows returned">
                  The query ran in {ms.toFixed(2)} ms and matched nothing.
                </EmptyState>
              ))}
            {schema && table && (
              <StructureDetails
                db={tab.db}
                table={table}
                version={grid}
                copy={cells.copy}
              />
            )}
          </>
        )}
      </div>
      <footer>
        <span>
          {tab.error && !grid
            ? table
              ? "Not loaded"
              : "Failed"
            : grid && !columns.length && !schema
              ? affected.toLocaleString() +
                (affected === 1 ? " row" : " rows") +
                " affected"
              : visible.length.toLocaleString() +
                " " +
                (schema ? "columns" : visible.length === 1 ? "row" : "rows")}
          {!table && truncated ? " · limit reached" : ""}
          {picked.length ? " · " + pickedLabel() : ""}
          {cellsPicked > 1 ? " · " + blockSize(range, cellsPicked) : ""}
        </span>
        {tally && <Tally tally={tally} copy={cells.copy} />}
        {hidden.size > 0 && (
          <button
            className="cell-tally"
            title={
              "Hidden: " +
              [...hidden].map((i) => columns[i]).join(", ") +
              ". Click to show them."
            }
            onClick={() => setHidden(new Set())}
          >
            <EyeOff size={13} />
            {hidden.size} hidden · Show all
          </button>
        )}
        {!table && visible.length > pageSize && (
          <>
            <Icon
              label="Previous page"
              disabled={!page}
              glyph={ChevronLeft}
              onClick={() => turn(page - 1)}
            />
            <PageNumber
              current={page + 1}
              total={Math.ceil(visible.length / pageSize)}
              busy={busy}
              go={(n) => turn(n - 1)}
            />
            <Icon
              label="Next page"
              glyph={ChevronRight}
              disabled={start + pageSize >= visible.length}
              onClick={() => turn(page + 1)}
            />
          </>
        )}
        {table && !schema && (
          <>
            <Icon
              label="Previous page"
              disabled={!offset || busy}
              glyph={ChevronLeft}
              onClick={() => load(offset - pageSize)}
            />
            <PageNumber
              current={offset / pageSize + 1}
              busy={busy}
              go={(n) => load((n - 1) * pageSize, true)}
            />
            <Icon
              label="Next page"
              glyph={ChevronRight}
              disabled={!truncated || busy}
              onClick={() => load(offset + pageSize)}
            />
          </>
        )}
        <div className="spacer" />
        {alter ? (
          <span>Review SQL before applying</span>
        ) : editable ? (
          <span>
            <PenLine size={13} />
            {tab.resultEdited
              ? "Saved · Rerun to refresh"
              : fullTable
                ? "Double-click a cell to edit"
                : "Click a cell to edit"}
          </span>
        ) : (
          <span>
            <LockKeyhole size={12} />
            <span className="wide" title={lock || grid?.readOnlyReason}>
              Read only
            </span>
          </span>
        )}
        <span className="engine wide">{engine}</span>
      </footer>
      {cells.element}
      <Discarded editor={editor} rows={displayed} />
      {field && (
        <FieldMenu
          {...field}
          rows={displayed}
          engine={engine}
          copy={cells.copy}
          rename={alter ? () => setColumn({ from: field.row[0] }) : null}
          close={() => setField(null)}
        />
      )}
      {header && (
        <HeaderMenu
          {...header}
          close={() => setHeader(null)}
          sort={sort}
          order={(next) => {
            turn(0);
            order(next);
          }}
          pageOnly={!!table}
          values={visible.map((row) => row[header.i])}
          hide={
            shown.length > 1
              ? () => {
                  setCells(null);
                  setHidden((prev) => new Set([...prev, header.name]));
                }
              : null
          }
          hiddenCount={hidden.size}
          names={shown.map((c) => columns[c])}
          fit={() => fitColumn(header.i, header.name)}
          resetWidth={
            widths[header.name] ? () => setWidth(header.name, null) : null
          }
          showAll={() => setHidden(new Set())}
          engine={engine}
          copy={cells.copy}
          error={error}
          selectColumn={() => {
            if (!displayed.length) return;
            chooseCells({
              anchor: [0, header.i],
              focus: [displayed.length - 1, header.i],
            });
            focusCell(0, header.i, { preventScroll: true });
          }}
          filterRows={openFilter}
        />
      )}
      {action && grid && (
        <RowChange
          tab={tab}
          {...action}
          connection={connection}
          close={() => setAction(null)}
          reload={() => load(offset)}
        />
      )}
      {view && grid && (
        <TableView
          tab={tab}
          connection={connection}
          apply={applyView}
          close={() => setView(false)}
        />
      )}
      {project && grid && !busy && !tab.error && (
        <QueryColumns
          grid={grid}
          fields={fields}
          engine={engine}
          connection={connection}
          close={() => setProject(false)}
          open={openDraft}
        />
      )}
      {column?.choose && alter && (
        <EditTable target={grid.target} fields={fields} choose={setColumn} />
      )}
      {column && !column.choose && (
        <Column
          tab={tab}
          connection={connection}
          from={column.from}
          close={() => setColumn(null)}
          refresh={async (change) => {
            find(null);
            order(null);
            await onSchema(change);
          }}
        />
      )}
    </section>
  );
}

// A keystroke updates the draft, not the previously executed result.
export const Grid = React.memo(Results, (a, b) => {
  if (a.tab.table || b.tab.table) return false;
  return (
    a.tab.id === b.tab.id &&
    a.tab.grid === b.tab.grid &&
    a.tab.fields === b.tab.fields &&
    a.tab.source === b.tab.source &&
    a.tab.plan === b.tab.plan &&
    a.tab.resultEdited === b.tab.resultEdited &&
    a.tab.ms === b.tab.ms &&
    a.tab.busy === b.tab.busy &&
    a.tab.error === b.tab.error &&
    a.connection === b.connection &&
    a.lock === b.lock &&
    a.offline === b.offline &&
    a.engine === b.engine
  );
});
