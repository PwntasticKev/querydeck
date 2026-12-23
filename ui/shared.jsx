import React, { useLayoutEffect, useRef } from "react";
import { X } from "lucide-react";
// Pointer coordinates and client rectangles are in viewport pixels, while
// CSS offsets and sizes are in the workspace's zoomed layout units.
export function workspaceScale(element) {
  return Number(getComputedStyle(element).getPropertyValue("--scale")) || 1;
}
export function Icon({ label, glyph: Glyph, ...props }) {
  return (
    <button
      type="button"
      className="icon"
      aria-label={label}
      title={label}
      {...props}
    >
      <Glyph size={16} />
    </button>
  );
}
// Require both ends of a primary pointer press to land on the backdrop.
// Dragging out while selecting text must never dismiss a dialog.
export function useBackdrop(close) {
  const pressed = useRef(false);
  function outside(e) {
    const r = e.currentTarget.getBoundingClientRect();
    return (
      e.target === e.currentTarget &&
      (e.clientX < r.left ||
        e.clientX >= r.right ||
        e.clientY < r.top ||
        e.clientY >= r.bottom)
    );
  }
  return {
    onPointerDown: (e) => {
      pressed.current = e.button === 0 && outside(e);
    },
    onClick: (e) => {
      const dismiss = pressed.current && outside(e);
      pressed.current = false;
      if (dismiss) close();
    },
  };
}
// React removes an open <dialog> without close(), so the browser never
// returns focus. Hand it back to whatever had it, unless something else
// (a new tab's editor, say) has already taken it.
export function restoreFocus(previous) {
  requestAnimationFrame(() => {
    const lost =
      !document.activeElement || document.activeElement === document.body;
    if (lost && previous?.isConnected) previous.focus({ preventScroll: true });
  });
}
export function Modal({ title, close, children, initialFocus }) {
  const ref = useRef();
  const opener = useRef(null);
  useLayoutEffect(() => {
    opener.current ??= document.activeElement;
    ref.current.showModal();
    if (initialFocus) ref.current.querySelector(initialFocus)?.focus();
  }, [initialFocus]);
  useLayoutEffect(() => () => restoreFocus(opener.current), []);
  return (
    <dialog
      ref={ref}
      {...useBackdrop(close)}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header>
        {title}
        <div className="spacer" />
        <Icon label="Close" glyph={X} onClick={close} />
      </header>
      {children}
    </dialog>
  );
}

// Only unused title-bar space belongs to the window. Leave tab and menu
// gestures, including clicks on their SVG children, to the controls.
export function titleBarPress(event) {
  if (
    event.button !== 0 ||
    event.ctrlKey ||
    event.target.closest("button,.switcher,.strip > div")
  )
    return;
  event.preventDefault();
  const op = event.detail === 2 ? "zoomWindow" : "dragWindow";
  window.ipc.postMessage(JSON.stringify({ op }));
}
// A centred message for a pane with nothing in it: what happened, and the
// one thing to do next.
export function EmptyState({ glyph: Glyph, title, children, action, tone }) {
  return (
    <div className={"empty-state" + (tone ? " " + tone : "")} role="status">
      {Glyph && (
        <span className="empty-glyph" aria-hidden="true">
          <Glyph size={20} />
        </span>
      )}
      <strong>{title}</strong>
      {children && <p>{children}</p>}
      {action && <div className="empty-actions">{action}</div>}
    </div>
  );
}
