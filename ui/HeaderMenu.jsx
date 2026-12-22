import React from "react";
import {
  ArrowUp,
  ArrowDown,
  ArrowUpDown,
  TextSelect,
  Copy,
  List,
  Brackets,
  Search,
  Eye,
  EyeOff,
  MoveHorizontal,
  RotateCcw,
  Columns3,
} from "lucide-react";
import { ContextMenu } from "./ContextMenu";
import { inList } from "./cellRange.mjs";
import { sqlName } from "./copyFormats.mjs";

const plural = (n) => n.toLocaleString() + (n === 1 ? " value" : " values");

// Right-click a column heading to sort by it, select it or copy from it.
export function HeaderMenu({
  i,
  name,
  x,
  y,
  close,
  sort,
  order,
  pageOnly,
  values,
  engine,
  copy,
  error,
  selectColumn,
  filterRows,
  hide,
  hiddenCount,
  showAll,
  fit,
  resetWidth,
  names,
}) {
  const sorted = sort?.i === i ? sort.sign : 0;
  const scope = pageOnly ? " this page" : "";
  const act = (fn) => () => {
    close();
    try {
      fn();
    } catch (e) {
      error(e.message);
    }
  };
  return (
    <ContextMenu
      target={{ x, y }}
      name={name}
      className="cell-menu"
      close={close}
    >
      <small title={name}>{name}</small>
      <button
        aria-pressed={sorted === 1}
        onClick={act(() => order({ i, name, sign: 1 }))}
      >
        <ArrowUp />
        Sort{scope} ascending
      </button>
      <button
        aria-pressed={sorted === -1}
        onClick={act(() => order({ i, name, sign: -1 }))}
      >
        <ArrowDown />
        Sort{scope} descending
      </button>
      <button disabled={!sorted} onClick={act(() => order(null))}>
        <ArrowUpDown />
        Clear sort
      </button>
      <hr />
      <button disabled={!values.length} onClick={act(selectColumn)}>
        <TextSelect />
        Select column
      </button>
      <button onClick={act(() => copy(name, "column name"))}>
        <Copy />
        Copy column name
      </button>
      {names.length > 1 && (
        <button
          title="Comma-separated, quoted where SQL needs it"
          onClick={act(() =>
            copy(
              names.map((n) => sqlName(n, engine)).join(", "),
              names.length + " column names",
            ),
          )}
        >
          <Columns3 />
          Copy {hiddenCount ? "shown" : "all"} column names
        </button>
      )}
      <button
        disabled={!values.length}
        onClick={act(() =>
          copy(values.map((v) => v ?? "").join("\n"), plural(values.length)),
        )}
      >
        <List />
        Copy {plural(values.length)}
      </button>
      <button
        disabled={!values.some((v) => v !== null)}
        onClick={act(() => copy(inList(values, engine), "IN list"))}
      >
        <Brackets />
        Copy as IN list
      </button>
      <hr />
      <button onClick={act(fit)}>
        <MoveHorizontal />
        Fit width to content
      </button>
      {resetWidth && (
        <button onClick={act(resetWidth)}>
          <RotateCcw />
          Reset width
        </button>
      )}
      <button disabled={!hide} onClick={act(() => hide())}>
        <EyeOff />
        Hide column
      </button>
      {hiddenCount > 0 && (
        <button onClick={act(showAll)}>
          <Eye />
          Show {hiddenCount} hidden {hiddenCount === 1 ? "column" : "columns"}
        </button>
      )}
      <button onClick={act(filterRows)}>
        <Search />
        {pageOnly ? "Find on page…" : "Filter rows…"}
      </button>
    </ContextMenu>
  );
}
