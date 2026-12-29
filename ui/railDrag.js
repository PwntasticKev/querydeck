import { useEffect, useRef } from "react";

const threshold = 5;
const edge = 24;

// Lifts a tile out of the rail. The others slide aside to show where it
// lands. Slots are measured once, as moving tiles would shift the target.
function lift(rail, tile, startY) {
  const tiles = Array.from(rail.querySelectorAll("[data-project]"));
  const bounds = rail.getBoundingClientRect();
  const boxes = tiles.map((node) => node.getBoundingClientRect());
  // The page can be zoomed, and transforms are in unzoomed pixels.
  const scale = boxes[0].height / tiles[0].offsetHeight || 1;
  const from = tiles.indexOf(tile);
  const step = boxes[1].top - boxes[0].top;
  const startScroll = rail.scrollTop;
  const shift = (node, dy) =>
    node.style.setProperty("--rail-shift", dy / scale + "px");
  let to = from;
  rail.setAttribute("data-reordering", "");
  tile.setAttribute("data-lifted", "");
  return {
    // Follows the pointer and returns whether the rail can scroll further.
    follow(y) {
      const old = rail.scrollTop;
      if (y < bounds.top + edge) rail.scrollTop -= 6;
      else if (y > bounds.bottom - edge) rail.scrollTop += 6;
      const wanted = y - startY + (rail.scrollTop - startScroll) * scale;
      const dy = Math.max(
        boxes[0].top - boxes[from].top,
        Math.min(boxes.at(-1).top - boxes[from].top, wanted),
      );
      to = from + Math.round(dy / step);
      tiles.forEach((node, i) => {
        if (i === from) shift(node, dy);
        else if (i > from && i <= to) shift(node, -step);
        else if (i < from && i >= to) shift(node, step);
        else shift(node, 0);
      });
      return old !== rail.scrollTop;
    },
    // The project it lands before, "" for the end, or null for no change.
    before() {
      if (to === from) return null;
      return tiles[to > from ? to + 1 : to]?.dataset.project ?? "";
    },
    remove() {
      rail.removeAttribute("data-reordering");
      tile.removeAttribute("data-lifted");
      for (const node of tiles) node.style.removeProperty("--rail-shift");
    },
  };
}

// Pointer dragging for project tiles. Touch still scrolls the rail. Escape
// cancels, and a drag never also counts as a click on the tile.
export function useRailDrag(move) {
  const stop = useRef(null);
  const moved = useRef(false);
  useEffect(() => () => stop.current?.(), []);
  function start(e, name) {
    moved.current = false;
    if (e.button !== 0 || e.ctrlKey || e.pointerType === "touch") return;
    stop.current?.();
    const tile = e.currentTarget;
    const rail = tile.closest(".project-rail");
    if (rail.querySelectorAll("[data-project]").length < 2) return;
    const { clientY: startY, pointerId } = e;
    let y = startY;
    let frame = 0;
    let drag = null;
    function draw() {
      frame = drag.follow(y) ? requestAnimationFrame(draw) : 0;
    }
    function track(event) {
      y = event.clientY;
      if (!drag) {
        if (Math.abs(y - startY) < threshold) return;
        drag = lift(rail, tile, startY);
        moved.current = true;
      }
      if (!frame) frame = requestAnimationFrame(draw);
    }
    function drop() {
      drag?.follow(y);
      const before = drag?.before() ?? null;
      cleanup();
      if (before !== null) move(name, before);
    }
    function escape(event) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      cleanup();
    }
    function cleanup() {
      cancelAnimationFrame(frame);
      drag?.remove();
      tile.removeEventListener("pointermove", track);
      tile.removeEventListener("pointerup", drop);
      tile.removeEventListener("pointercancel", cleanup);
      tile.removeEventListener("lostpointercapture", cleanup);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cleanup);
      stop.current = null;
    }
    stop.current = cleanup;
    tile.setPointerCapture(pointerId);
    tile.addEventListener("pointermove", track);
    tile.addEventListener("pointerup", drop);
    tile.addEventListener("pointercancel", cleanup);
    tile.addEventListener("lostpointercapture", cleanup);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cleanup);
  }
  return { start, dragged: (e) => e.detail > 0 && moved.current };
}
