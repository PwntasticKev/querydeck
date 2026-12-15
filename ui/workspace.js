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
  openTab,
  closeTab,
  activate,
  cancel,
  history,
  showTabs,
  findTable,
  add,
}) {
  const { handle } = useStableHandlers({
    handle(event) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        !(
          event.metaKey ||
          event.ctrlKey ||
          (overlay && event.key === "Escape")
        ) ||
        document.querySelector("dialog[open],.cell-input")
      )
        return;
      if (event.shiftKey && !event.altKey && (event.metaKey || event.ctrlKey)) {
        const shortcut = { f: findTable, n: add }[event.key.toLowerCase()];
        if (shortcut) {
          event.preventDefault();
          shortcut();
          return;
        }
      }
      if (overlay) {
        if (event.key === "Escape") {
          event.preventDefault();
          dismiss();
        }
        return;
      }
      if (event.shiftKey && !event.altKey && event.key.toLowerCase() === "o") {
        event.preventDefault();
        showTabs();
        return;
      }
      if (event.shiftKey && !event.altKey && event.key.toLowerCase() === "h") {
        event.preventDefault();
        history();
        return;
      }
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey)
        return;
      const key = event.key.toLowerCase();
      const action =
        key === "t"
          ? openTab
          : key === "w"
            ? closeTab
            : key === "."
              ? cancel
              : /^[1-9]$/.test(key)
                ? () => activate(Number(key) - 1)
                : null;
      if (!action) return;
      event.preventDefault();
      action();
    },
  });
  useLayoutEffect(() => {
    document.addEventListener("keydown", handle);
    return () => document.removeEventListener("keydown", handle);
  }, [handle]);
}
