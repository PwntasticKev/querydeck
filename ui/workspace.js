import { chord, commandFor, tabStep } from "./preferences.mjs";
import { windows } from "./engines.mjs";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useStableHandlers } from "./stable";

const compact = window.matchMedia("(max-width: 740px)");
function subscribe(notify) {
  compact.addEventListener("change", notify);
  return () => compact.removeEventListener("change", notify);
}
export function useSidebar() {
  const narrow = useSyncExternalStore(subscribe, () => compact.matches);
  const [desktop, setDesktop] = useState(true);
  const [drawer, setDrawer] = useState(false);
  const restoreFocus = useRef(false);
  const side = narrow ? drawer : desktop;
  const toggle = narrow ? setDrawer : setDesktop;
  useLayoutEffect(() => {
    if (!narrow) setDrawer(false);
    if (narrow && drawer)
      document.querySelector('aside input[aria-label="Find tables"]')?.focus();
    else if (restoreFocus.current)
      document.querySelector('.tabs [aria-label="Show sidebar"]')?.focus();
    restoreFocus.current = false;
  }, [drawer, narrow, side]);
  function dismiss() {
    restoreFocus.current = true;
    toggle(false);
  }
  return { side, toggle, dismiss, overlay: narrow && drawer };
}

// Native dialogs, cell editors and the compact drawer own the keyboard.
export function useWorkspaceKeys({
  overlay,
  dismiss,
  keys,
  activate,
  cycle,
  ...actions
}) {
  const { handle } = useStableHandlers({
    handle(event) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        !(
          event.metaKey ||
          event.ctrlKey ||
          (overlay && event.key === "Escape")
        ) ||
        document.querySelector("dialog[open],.cell-input")
      )
        return;
      const step = overlay ? 0 : tabStep(event, !windows);
      if (step) {
        event.preventDefault();
        event.stopPropagation();
        cycle(step);
        return;
      }
      const id = commandFor(keys, event);
      // Ctrl+K deletes to the end of the line in Mac text fields.
      if (id === "palette" && !windows && !event.metaKey) return;
      if (
        overlay &&
        !["palette", "findTable", "add", "settings"].includes(id)
      ) {
        if (event.key === "Escape") {
          event.preventDefault();
          dismiss();
        }
        return;
      }
      const key = chord(event);
      const action = /^[1-9]$/.test(key)
        ? () => activate(Number(key) - 1)
        : actions[id];
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) action();
    },
  });
  useLayoutEffect(() => {
    // The editor may consume custom chords. Let local fields handle Escape first.
    const capture = (event) => {
      if (event.key !== "Escape") handle(event);
    };
    const bubble = (event) => {
      if (event.key === "Escape") handle(event);
    };
    document.addEventListener("keydown", capture, true);
    document.addEventListener("keydown", bubble);
    return () => {
      document.removeEventListener("keydown", capture, true);
      document.removeEventListener("keydown", bubble);
    };
  }, [handle]);
}
