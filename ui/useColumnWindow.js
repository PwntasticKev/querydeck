import { useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Preferences } from "./Preferences";
import {
  COLUMN_LIMIT,
  FOLLOW,
  OVERSCAN,
  textMeasurer,
  naturalWidths,
  offsetsOf,
  mountedColumns,
} from "./columnWindow.mjs";

const measurers = new Map();
function measurer(font) {
  if (!measurers.has(font)) {
    const context = document.createElement("canvas").getContext("2d");
    context.font = font;
    measurers.set(
      font,
      textMeasurer((char) => context.measureText(char).width),
    );
  }
  return measurers.get(font);
}
const familyOf = (node) => getComputedStyle(node).fontFamily;

// Mounts only the columns near the viewport of a wide result. Returns null
// parts for narrower ones, which keep every cell. `pins` lists columns that
// must survive scrolling: focus, an open edit, selected text.
export function useColumnWindow({
  scroll,
  columns,
  shown,
  rows,
  widths,
  sorted,
  left: savedLeft,
  pins,
  editing,
}) {
  const on = shown.length > COLUMN_LIMIT;
  const prefs = useContext(Preferences);
  const [family, setFamily] = useState(null);
  const [view, setView] = useState({ left: savedLeft ?? 0, pinned: [] });
  const [width, setWidth] = useState(window.innerWidth);
  const natural = useMemo(() => {
    if (!on) return null;
    const font =
      family ?? familyOf(document.querySelector(".app") ?? document.body);
    return naturalWidths({
      columns,
      rows,
      cell: measurer("400 13px " + font),
      head: measurer("500 12.5px " + font),
      sorted,
    });
  }, [on, columns, rows, family, sorted]);
  const sizes = useMemo(
    () => natural?.map((px, i) => widths[columns[i]] ?? px),
    [natural, widths, columns],
  );
  const offsets = useMemo(
    () => (on ? offsetsOf(shown, sizes) : null),
    [on, shown, sizes],
  );
  const mounted = useMemo(
    () =>
      on
        ? mountedColumns(
            shown,
            offsets,
            view.left,
            width,
            editing === undefined ? view.pinned : [...view.pinned, editing],
          )
        : null,
    [on, shown, offsets, view, width, editing],
  );
  const latest = useRef();
  useLayoutEffect(() => {
    latest.current = { mounted, view, pins };
  });
  function follow() {
    const node = scroll.current;
    const { mounted, view, pins } = latest.current;
    if (!node || !mounted) return;
    const left = node.scrollLeft;
    const moved = Math.abs(left - view.left);
    if (moved < FOLLOW) return;
    const next = () => setView({ left, pinned: pins() });
    // A jump past the mounted columns must not paint an empty frame.
    if (moved > OVERSCAN) flushSync(next);
    else next();
  }
  useLayoutEffect(() => {
    const node = scroll.current;
    if (!on || !node) return;
    const measure = () => setWidth(node.clientWidth);
    measure();
    node.addEventListener("scroll", follow, { passive: true });
    const resize = new ResizeObserver(measure);
    resize.observe(node);
    return () => {
      node.removeEventListener("scroll", follow);
      resize.disconnect();
    };
  }, [on]);
  useLayoutEffect(() => {
    if (on) setFamily(familyOf(scroll.current));
  }, [on, prefs]);
  // Puts one column's cells in the page now, so the caller can focus one.
  // Scrolling to it then moves the window there.
  function mount(column) {
    const { mounted } = latest.current;
    if (!mounted || column < 0 || mounted.includes(column)) return;
    flushSync(() =>
      setView((v) => ({ left: v.left, pinned: [...v.pinned, column] })),
    );
  }
  return { mounted, sizes, mount };
}
