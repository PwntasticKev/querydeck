import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { extendRange } from "./cellRange.mjs";

// The body cell under a node, as a page row and a result column. The row
// number column is -1. Open editors and the add-column row never count.
function cellAt(node, count) {
  const td = node?.closest?.("tbody td");
  if (!td || td.closest(".editing")) return null;
  const r = td.parentElement.sectionRowIndex;
  if (r < 0 || r >= count) return null;
  return { td, r, c: td.cellIndex - 1 };
}

const EDGE = 32;
const STEP = 22;

// Sweeping across cells selects a rectangle and sweeping down row numbers
// selects rows. A press that stays inside one cell is still a plain click,
// so clicking to edit, selecting text in a cell and row picks are unchanged.
export function useCellDrag({ scroll, rows, range, chooseCells, pickRows }) {
  const [active, setActive] = useState(false);
  const sweep = useRef(null);
  const swallow = useRef(false);
  const latest = useRef(null);
  useLayoutEffect(() => {
    latest.current = { rows, chooseCells, pickRows };
  });
  const listeners = useRef(null);
  useEffect(() => () => listeners.current?.(), []);

  function focusCell(r, c) {
    scroll.current
      ?.querySelector("tbody")
      ?.rows[r]?.cells[c + 1]?.focus({ preventScroll: true });
  }
  // Keep sweeping past the visible edge by nudging the scroller.
  function nudge(e) {
    const node = scroll.current;
    if (!node) return;
    const box = node.getBoundingClientRect();
    const head = node.querySelector("thead")?.offsetHeight ?? 0;
    const dy =
      e.clientY > box.bottom - EDGE
        ? STEP
        : e.clientY < box.top + head + EDGE / 2
          ? -STEP
          : 0;
    const dx =
      e.clientX > box.right - EDGE
        ? STEP
        : e.clientX < box.left + EDGE
          ? -STEP
          : 0;
    if (dx || dy) node.scrollBy(dx, dy);
  }
  function move(e) {
    const s = sweep.current;
    if (!s) return;
    nudge(e);
    const { rows, chooseCells, pickRows } = latest.current;
    const at = cellAt(
      document.elementFromPoint(e.clientX, e.clientY),
      rows.length,
    );
    if (!at) return;
    if (s.rows) {
      if (at.r === s.last) return;
      s.last = at.r;
      s.moved = true;
      pickRows(s.from, at.r);
      return;
    }
    const spot = [at.r, Math.max(0, at.c)];
    if (spot[0] === s.last[0] && spot[1] === s.last[1]) return;
    s.last = spot;
    if (!s.moved) {
      s.moved = true;
      setActive(true);
    }
    window.getSelection()?.removeAllRanges();
    chooseCells({ anchor: s.anchor, focus: spot });
  }
  function end() {
    const s = sweep.current;
    sweep.current = null;
    listeners.current?.();
    setActive(false);
    if (!s?.moved) return;
    // The click that ends a sweep is not an edit or a row pick.
    swallow.current = true;
    setTimeout(() => (swallow.current = false));
    if (s.rows) focusCell(s.last, -1);
    else focusCell(...s.last);
  }
  function begin(state) {
    sweep.current = state;
    listeners.current?.();
    document.addEventListener("mousemove", move);
    document.addEventListener("mouseup", end);
    listeners.current = () => {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("mouseup", end);
      listeners.current = null;
    };
  }
  function onMouseDown(e) {
    if (e.button !== 0) return;
    const at = cellAt(e.target, rows.length);
    if (!at) return;
    const modified = e.metaKey || e.ctrlKey || e.altKey;
    if (at.c < 0) {
      // Modified clicks on row numbers keep their toggle and range picks.
      if (modified || e.shiftKey) return;
      e.preventDefault();
      at.td.focus({ preventScroll: true });
      begin({ rows: true, from: at.r, last: at.r, moved: false });
      return;
    }
    if (modified) return;
    // Shift-click grows the block, or starts one from the cell clicked last.
    const from = range
      ? null
      : e.shiftKey && cellAt(document.activeElement, rows.length);
    const anchor = range?.anchor ?? (from?.c >= 0 ? [from.r, from.c] : null);
    if (e.shiftKey && anchor) {
      e.preventDefault();
      chooseCells(extendRange({ anchor, focus: anchor }, [at.r, at.c]));
      begin({ anchor, last: [at.r, at.c], moved: true });
      return;
    }
    if (e.shiftKey) return;
    begin({ anchor: [at.r, at.c], last: [at.r, at.c], moved: false });
  }
  function onClickCapture(e) {
    if (!swallow.current) return;
    swallow.current = false;
    e.stopPropagation();
    e.preventDefault();
  }
  return { active, onMouseDown, onClickCapture };
}
