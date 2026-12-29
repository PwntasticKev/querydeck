export const commands = {
  palette: ["Command palette", "K"],
  settings: ["Open settings", ","],
  openTab: ["New query", "T"],
  closeTab: ["Close tab", "W"],
  reopenTab: ["Reopen closed tab", "Shift+T"],
  showTabs: ["Find open tabs", "Shift+O"],
  history: ["Query history", "Shift+H"],
  findTable: ["Find tables", "Shift+F"],
  add: ["New connection", "Shift+N"],
  run: ["Run selection or editor", "Enter"],
  current: ["Run current statement", "Shift+Enter"],
  cancel: ["Cancel query", "."],
  zoomIn: ["Zoom in", "="],
  zoomOut: ["Zoom out", "-"],
  zoomReset: ["Reset zoom", "0"],
};
export const defaults = Object.fromEntries(
  Object.entries(commands).map(([id, [, key]]) => [id, key]),
);
// Shortcuts added after bindings could be saved. An older choice of the same
// key wins, and the newer command starts unassigned.
const added = ["palette"];
export const editorDefaults = {
  palette: "Auto",
  font: "",
  size: 14,
  leading: 1.65,
  numbers: true,
  minimap: false,
  wrap: true,
  folding: true,
  highlight: "Line",
  keywordCase: "lower",
};
export const accents = {
  Indigo: "",
  Violet: "#7547c1",
  Blue: "#1264c0",
  Teal: "#00766c",
  Green: "#237446",
  Amber: "#995903",
  Orange: "#b6460a",
  Red: "#bf3348",
  Rose: "#ae3573",
};
export function readPreferences(raw, legacy) {
  const editor = { ...editorDefaults };
  for (const key of Object.keys(editor)) {
    const value = raw?.editor?.[key];
    if (typeof value === typeof editor[key]) editor[key] = value;
  }
  if (!Number.isInteger(editor.size) || editor.size < 10 || editor.size > 32)
    editor.size = editorDefaults.size;
  if (!(editor.leading >= 1.2 && editor.leading <= 2.2))
    editor.leading = editorDefaults.leading;
  if (!["lower", "upper", "preserve"].includes(editor.keywordCase))
    editor.keywordCase = editorDefaults.keywordCase;
  const keys = { ...defaults };
  for (const id of Object.keys(keys)) {
    const key = raw?.keys?.[id];
    if (typeof key === "string" && (!key || validKey(key))) keys[id] = key;
  }
  for (const id of added)
    if (
      raw?.keys?.[id] === undefined &&
      Object.keys(keys).some(
        (other) => other !== id && keys[other] === keys[id],
      )
    )
      keys[id] = "";
  const assigned = Object.values(keys).filter(Boolean);
  const theme = raw?.theme ?? legacy;
  return {
    theme: ["light", "dark", "dimmed"].includes(theme) ? theme : "system",
    accent: Object.hasOwn(accents, raw?.accent) ? raw.accent : "Indigo",
    font: typeof raw?.font === "string" ? raw.font : "",
    // Open every saved connection at launch and after it is lost.
    autoConnect: raw?.autoConnect !== false,
    zoom:
      Number.isInteger(raw?.zoom) && raw.zoom >= 80 && raw.zoom <= 140
        ? raw.zoom
        : 100,
    name: typeof raw?.name === "string" ? raw.name : "",
    avatar: typeof raw?.avatar === "string" ? raw.avatar : "Initials",
    editor,
    keys: new Set(assigned).size === assigned.length ? keys : defaults,
  };
}
export function chord(e) {
  if (
    !(e.ctrlKey || e.metaKey) ||
    e.isComposing ||
    e.getModifierState?.("AltGraph")
  )
    return "";
  if (e.key === "+" && !e.altKey) return "=";
  const key = e.key === "Enter" ? "Enter" : e.key.toUpperCase();
  if (!/^(Enter|[A-Z0-9,.=/-])$/.test(key)) return "";
  return (e.altKey ? "Alt+" : "") + (e.shiftKey ? "Shift+" : "") + key;
}
// Standard tab switching, fixed like a browser's: Ctrl+Tab and
// Ctrl+PageDown everywhere, plus Cmd+Shift+] on the Mac. Returns +1 for the
// next tab, -1 for the previous one, 0 for anything else.
export function tabStep(e, mac) {
  if (e.isComposing || e.altKey) return 0;
  if (e.ctrlKey && !e.metaKey) {
    if (e.key === "Tab") return e.shiftKey ? -1 : 1;
    if (!e.shiftKey && e.key === "PageDown") return 1;
    if (!e.shiftKey && e.key === "PageUp") return -1;
  }
  if (mac && e.metaKey && e.shiftKey && !e.ctrlKey) {
    if (e.code === "BracketRight") return 1;
    if (e.code === "BracketLeft") return -1;
  }
  return 0;
}
// The tab `step` places away from `current`, wrapping at either end.
export function neighbor(tabs, current, step) {
  if (!tabs.length) return undefined;
  const at = Math.max(0, tabs.indexOf(current));
  return tabs[(at + step + tabs.length) % tabs.length];
}
export function validKey(key) {
  return (
    /^(Alt\+)?(Shift\+)?(Enter|[A-Z0-9,.=/-])$/.test(key) &&
    // Reserved by the system and the app menu (Hide, Minimize).
    !/^[1-9ACVXZYSFQRHM]$/.test(key)
  );
}
export function commandFor(keys, event) {
  const key = chord(event);
  return key && Object.keys(keys).find((id) => keys[id] === key);
}
