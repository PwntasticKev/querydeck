import { useEffect, useRef, useState } from "react";

const threshold = 6;
const edge = 28;

// Scrolls the list while the pointer rests near its top or bottom edge.
function autoScroll(list, point, retarget) {
  let frame = 0;
  const step = () => {
    const box = list.getBoundingClientRect();
    const up = point.y < box.top + edge && list.scrollTop > 0;
    const down =
      point.y > box.bottom - edge &&
      list.scrollTop + list.clientHeight < list.scrollHeight;
    if (up || down) {
      list.scrollTop += up ? -6 : 6;
      retarget();
    }
    frame = requestAnimationFrame(step);
  };
  frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
}

// The connection row after `row` in the same list, skipping the dragged one.
function nextRow(row, id) {
  let next = row.nextElementSibling;
  while (next && (!next.matches(".source[data-id]") || next.dataset.id === id))
    next = next.nextElementSibling;
  return next;
}

// What sits under the pointer: a connection row (drop before or after it),
// a project heading or rail tile (drop at the end of that project), or the
// new-project tile.
export function dropTarget(x, y, id) {
  const el = document.elementFromPoint(x, y);
  const row = el?.closest(".sources .source[data-id]");
  if (row && row.dataset.id !== id) {
    const box = row.getBoundingClientRect();
    // Bubbles sit side by side, rows below each other.
    const after = row.matches(".bubble")
      ? x > box.left + box.width / 2
      : y > box.top + box.height / 2;
    const before = after
      ? (nextRow(row, id)?.dataset.id ?? "")
      : row.dataset.id;
    return {
      key: row.dataset.id + (after ? ":after" : ":before"),
      row: row.dataset.id,
      after,
      project: row.dataset.project ?? "",
      before,
    };
  }
  const spot = el?.closest("[data-drop-project]");
  if (spot)
    return {
      key: "project:" + spot.dataset.dropProject,
      project: spot.dataset.dropProject,
      before: "",
    };
  if (el?.closest("[data-drop-new]")) return { key: "new", create: true };
  return null;
}

// A copy of the row that follows the pointer. It floats, so it has a shadow.
function ghost(source) {
  const el = source.cloneNode(true);
  el.className = "connection-ghost";
  el.removeAttribute("id");
  el.setAttribute("aria-hidden", "true");
  el.inert = true;
  el.style.width = source.getBoundingClientRect().width + "px";
  (source.closest(".app") ?? document.body).append(el);
  return el;
}

// Pointer dragging for connection rows. Mouse, pen and touch all work, and
// HTML drag and drop is avoided because WebView2 reserves it for files.
// Escape cancels. A drag never also counts as a click on the row.
export function useConnectionDrag(drop) {
  const [drag, setDrag] = useState(null);
  const moved = useRef(false);
  const stop = useRef(null);
  useEffect(() => () => stop.current?.(), []);
  function start(e, id) {
    if (e.button !== 0 || id === "sample") return;
    const source = e.currentTarget;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const list = source.closest(".sources");
    const point = { x: x0, y: y0 };
    let copy = null;
    let target = null;
    let stopScroll = null;
    const retarget = () => {
      const next = dropTarget(point.x, point.y, id);
      if (next?.key !== target?.key) {
        target = next;
        setDrag({ id, target });
      }
    };
    const follow = (ev) => {
      point.x = ev.clientX;
      point.y = ev.clientY;
      if (!copy) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < threshold) return;
        copy = ghost(source);
        setDrag({ id, target: null });
        if (list) stopScroll = autoScroll(list, point, retarget);
      }
      copy.style.transform =
        "translate(" + (ev.clientX + 10) + "px, " + (ev.clientY + 6) + "px)";
      retarget();
    };
    const finish = (ev) => {
      cleanup();
      if (!copy) return;
      moved.current = true;
      setTimeout(() => (moved.current = false));
      if (ev?.type === "pointerup" && target) drop(id, target);
    };
    const cancel = (ev) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      target = null;
      finish();
    };
    function cleanup() {
      window.removeEventListener("pointermove", follow);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      window.removeEventListener("keydown", cancel, true);
      copy?.remove();
      stopScroll?.();
      stop.current = null;
      setDrag(null);
    }
    stop.current = cleanup;
    window.addEventListener("pointermove", follow);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    window.addEventListener("keydown", cancel, true);
  }
  // Swallows the click that ends a drag.
  function guard(e) {
    if (!moved.current) return;
    e.preventDefault();
    e.stopPropagation();
  }
  return { drag, start, guard };
}
