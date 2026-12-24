import { useEffect, useRef } from "react";
import { store } from "./ipc";

// Storage writes are synchronous and hold every draft, so a burst of typing
// writes at most this often. The first change after a pause is written at once.
export const SAVE_EVERY = 1000;
const waiting = new Set();

// Writes whatever is still waiting. The page may be gone right after this.
export function flushSaved() {
  for (const write of [...waiting]) write();
}
window.addEventListener("pagehide", flushSaved);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) flushSaved();
});

// Keeps a storage key up to date with a value. Contents that did not change
// skip the write. `every` is 0 for a value that must be stored as soon as it
// changes, such as history, where a removed query has to be gone at once.
export function useSaved(key, value, every = SAVE_EVERY) {
  const state = useRef(null);
  state.current ??= { json: null, at: -Infinity, timer: null };
  useEffect(() => {
    const s = state.current;
    s.value = value;
    s.write ??= () => {
      clearTimeout(s.timer);
      s.timer = null;
      waiting.delete(s.write);
      s.at = performance.now();
      const json = JSON.stringify(s.value);
      if (json === s.json) return;
      s.json = json;
      store(key, json);
    };
    if (s.timer !== null) return;
    const wait = s.at + every - performance.now();
    if (wait <= 0) return s.write();
    waiting.add(s.write);
    s.timer = setTimeout(s.write, wait);
  }, [key, value, every]);
}
