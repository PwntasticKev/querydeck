import { useLayoutEffect, useRef } from "react";

const threshold = 6;
const edge = 26;

// Keep a non-interactive copy outside the scrolling strip so the tab can
// follow the pointer past either edge without clipping or changing layout.
function bubble(tab, width) {
  const el = document.createElement("div");
  el.className = "tab-bubble";
  el.setAttribute("aria-hidden", "true");
  el.inert = true;
  el.style.width = width + "px";
  for (const child of tab.firstElementChild.children)
    el.append(child.cloneNode(true));
  tab.closest(".app").append(el);
  return el;
}

// Use the original tab midpoints for hit testing. Measuring the translated
// tabs mid-animation would make the target jump back and forth.
function layout(bar, tab) {
  const bounds = bar.getBoundingClientRect();
  const slots = Array.from(bar.children, (node) => {
    const rect = node.getBoundingClientRect();
    const left = rect.left - bounds.left + bar.scrollLeft;
    return { node, left, width: rect.width, center: left + rect.width / 2 };
  });
  const from = slots.findIndex((s) => s.node === tab);
  const source = slots[from];
  const gap = parseFloat(getComputedStyle(bar).columnGap) || 0;
  const span = source.width + gap;
  let last = from;
  function show(to) {
    if (last === to) return;
    last = to;
    const position = slots[to];
    const offset =
      position.left -
      source.left +
      (to > from ? position.width - source.width : 0);
    slots.forEach(({ node }, i) => {
      const dx =
        i === from
          ? offset
          : i >= to && i < from
            ? span
            : i <= to && i > from
              ? -span
              : 0;
      node.style.setProperty("--tab-shift", dx + "px");
    });
  }
  function target(x) {
    const cursor = x - bounds.left + bar.scrollLeft;
    const next = slots.findIndex((s, i) => i !== from && cursor < s.center);
    const index = next < 0 ? slots.length : next;
    show(index > from ? index - 1 : index);
    return slots[index]?.node.dataset.id ?? null;
  }
  return {
    bounds,
    source,
    target,
    reset: () => show(from),
    clear: () =>
      slots.forEach(({ node }) => node.style.removeProperty("--tab-shift")),
  };
}

function lift(bar, tab, startX, startY) {
  const { bounds, source, target, reset, clear } = layout(bar, tab);
  const grabX = startX - bounds.left + bar.scrollLeft - source.left;
  const grabY = startY - tab.getBoundingClientRect().top;
  const floating = bubble(tab, source.width);
  const height = floating.offsetHeight;
  bar.setAttribute("data-reordering", "");
  tab.setAttribute("data-lifted", "");
  function preview(x, y) {
    const left = Math.max(
      4,
      Math.min(innerWidth - source.width - 4, x - grabX),
    );
    const top = Math.max(4, Math.min(innerHeight - height - 4, y - grabY + 5));
    floating.style.transform = "translate3d(" + left + "px," + top + "px,0)";
    const outside =
      y < bounds.top - 8 ||
      y > bounds.bottom + 8 ||
      x < bounds.left - 8 ||
      x > bounds.right + 8;
    floating.toggleAttribute("data-outside", outside);
    if (outside) {
      reset();
      return;
    }
    return target(x);
  }
  function scroll(x) {
    const speed = x < bounds.left + edge ? -8 : x > bounds.right - edge ? 8 : 0;
    if (!speed) return false;
    const old = bar.scrollLeft;
    bar.scrollLeft += speed;
    return old !== bar.scrollLeft;
  }
  function remove() {
    floating.remove();
    bar.removeAttribute("data-reordering");
    tab.removeAttribute("data-lifted");
    clear();
  }
  return { preview, scroll, remove };
}

// Touch still scrolls the strip. Only a successful drop changes React state.
export function useTabDrag(strip, move) {
  const stop = useRef(null);
  const skipClick = useRef(false);
  useLayoutEffect(() => () => stop.current?.(), []);
  function start(e, id) {
    skipClick.current = false;
    if (
      e.button !== 0 ||
      e.ctrlKey ||
      !e.isPrimary ||
      e.pointerType === "touch"
    )
      return;
    stop.current?.();
    const bar = strip.current;
    if (bar.children.length < 2) return;
    const button = e.currentTarget,
      tab = button.parentElement;
    const startX = e.clientX,
      startY = e.clientY,
      pointer = e.pointerId;
    const initialScroll = bar.scrollLeft;
    let x = startX,
      y = startY,
      frame,
      drag;
    const observer = new MutationObserver(cancel);
    function draw() {
      frame = undefined;
      if (!button.isConnected) {
        cancel();
        return;
      }
      if (drag.preview(x, y) !== undefined && drag.scroll(x))
        frame = requestAnimationFrame(draw);
    }
    function track(event) {
      if (event.pointerId !== pointer) return;
      x = event.clientX;
      y = event.clientY;
      if (!drag) {
        if (Math.abs(x - startX) < threshold) return;
        drag = lift(bar, tab, startX, startY);
        skipClick.current = true;
        observer.observe(bar, { childList: true });
      }
      if (frame === undefined) frame = requestAnimationFrame(draw);
    }
    function cancel() {
      if (drag) bar.scrollLeft = initialScroll;
      cleanup();
    }
    function cleanup() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      drag?.remove();
      button.removeEventListener("pointermove", track);
      button.removeEventListener("pointerup", drop);
      button.removeEventListener("pointercancel", cancel);
      button.removeEventListener("lostpointercapture", cancel);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("resize", cancel);
      window.removeEventListener("keydown", escape, true);
      stop.current = null;
    }
    function escape(event) {
      if (event.key === "Escape" || event.metaKey || event.ctrlKey) {
        event.preventDefault();
        cancel();
      }
    }
    function drop(event) {
      if (event.pointerId !== pointer) return;
      const before = drag?.preview(event.clientX, event.clientY);
      if (before === undefined) return cancel();
      cleanup();
      move(id, before);
    }
    stop.current = cancel;
    button.setPointerCapture(pointer);
    button.addEventListener("pointermove", track);
    button.addEventListener("pointerup", drop);
    button.addEventListener("pointercancel", cancel);
    button.addEventListener("lostpointercapture", cancel);
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancel);
    window.addEventListener("resize", cancel);
  }
  return { start, ignoreClick: (e) => e.detail > 0 && skipClick.current };
}
