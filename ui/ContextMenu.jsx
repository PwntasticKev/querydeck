import React, { useLayoutEffect, useRef } from "react";
import { useBackdrop, workspaceScale, restoreFocus } from "./shared";

export function menuPosition(e) {
  e.preventDefault();
  const rect = e.currentTarget.getBoundingClientRect();
  return { x: e.clientX || rect.left, y: e.clientY || rect.bottom };
}

// Opens right under the button that was pressed.
export function menuBelow(e) {
  const rect = e.currentTarget.getBoundingClientRect();
  return { x: rect.left, y: rect.bottom + 4 };
}

export function ContextMenu({
  target: { x, y },
  name,
  close,
  children,
  className = "",
}) {
  const ref = useRef(null);
  const opener = useRef(null);
  useLayoutEffect(() => () => restoreFocus(opener.current), []);
  useLayoutEffect(() => {
    const node = ref.current;
    opener.current ??= document.activeElement;
    node.showModal();
    const fit = () => {
      const scale = workspaceScale(node);
      node.style.left =
        Math.max(
          6,
          Math.min(x / scale, innerWidth / scale - node.offsetWidth - 6),
        ) + "px";
      node.style.top =
        Math.max(
          6,
          Math.min(y / scale, innerHeight / scale - node.offsetHeight - 6),
        ) + "px";
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    window.addEventListener("resize", fit);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", fit);
      node.close();
    };
  }, [x, y]);
  function navigate(e) {
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const items = Array.from(ref.current.querySelectorAll("button:enabled"));
    const i = items.indexOf(document.activeElement);
    const step = e.key === "ArrowDown" ? 1 : -1;
    const next =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? items.length - 1
          : (i + step + items.length) % items.length;
    items[next]?.focus();
  }
  return (
    <dialog
      ref={ref}
      {...useBackdrop(close)}
      className={"tab-actions " + className}
      aria-label={"Actions for " + name}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onKeyDown={navigate}
    >
      {children}
    </dialog>
  );
}
