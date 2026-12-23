import React, { createContext, useContext, useState, useEffect } from "react";
import { windows } from "./engines.mjs";
import { readPreferences, accents } from "./preferences.mjs";
import { saved, save } from "./ipc";
export const Preferences = createContext(null);
export const mod = windows ? "Ctrl" : "⌘";
export function shortcut(key) {
  return key ? [mod, ...key.split("+")].join(" ").replace("Enter", "↵") : "";
}
export function useHints() {
  const { keys } = useContext(Preferences);
  return (id) => (keys[id] ? " · " + shortcut(keys[id]) : "");
}
function resolveTheme(choice, dark) {
  return choice === "system" ? (dark ? "dark" : "light") : choice;
}
// The page behind the app (and the macOS overscroll area) matches the theme.
function paintPage(theme) {
  document.documentElement.className = theme;
}
// Runs before the first render so launch never flashes the wrong colour.
export function paintStoredTheme() {
  const { theme } = readPreferences(
    saved("preferences", {}),
    saved("theme", null),
  );
  paintPage(
    resolveTheme(theme, matchMedia("(prefers-color-scheme: dark)").matches),
  );
}
export function usePreferences() {
  const [prefs, set] = useState(() =>
    readPreferences(saved("preferences", {}), saved("theme", null)),
  );
  const [dark, follow] = useState(
    () => matchMedia("(prefers-color-scheme: dark)").matches,
  );
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const update = () => follow(media.matches);
    media.addEventListener("change", update);
    update();
    return () => media.removeEventListener("change", update);
  }, []);
  function change(patch) {
    set((current) => {
      const next = { ...current, ...patch };
      save("preferences", next);
      return next;
    });
  }
  const theme = resolveTheme(prefs.theme, dark);
  useEffect(() => paintPage(theme), [theme]);
  const accent = accents[prefs.accent];
  const style = {
    fontFamily: prefs.font.trim()
      ? JSON.stringify(prefs.font.trim()) + ", sans-serif"
      : undefined,
    "--scale": prefs.zoom / 100,
    zoom: prefs.zoom / 100,
    height: 10000 / prefs.zoom + "dvh",
    ...(accent && {
      "--accent": accent,
      "--blue":
        theme === "light"
          ? accent
          : "color-mix(in srgb, var(--accent) 44%, white)",
      "--tint": "color-mix(in srgb, var(--blue) 15%, var(--base))",
      "--focusCell": "color-mix(in srgb, var(--blue) 10%, var(--base))",
    }),
  };
  return { prefs, change, theme, style };
}
