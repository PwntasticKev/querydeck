// Column widths and hidden columns remembered per table, so reopening a
// table looks the way it was left. Stored by connection and table name.
export const LAYOUT_LIMIT = 200;

export function layoutKey(db, table) {
  return db + "\u0000" + table;
}

export function readLayout(all, key) {
  const found = all?.[key];
  return {
    widths:
      found?.widths && typeof found.widths === "object" ? found.widths : {},
    hidden: Array.isArray(found?.hidden) ? found.hidden : [],
  };
}

// Returns the new store. An empty layout removes its entry, the latest
// layout moves to the end, and the oldest drop off past `limit`.
export function writeLayout(
  all,
  key,
  { widths, hidden },
  limit = LAYOUT_LIMIT,
) {
  const next = { ...all };
  delete next[key];
  if (Object.keys(widths).length || hidden.length)
    next[key] = { widths, hidden };
  const keys = Object.keys(next);
  for (const old of keys.slice(0, Math.max(0, keys.length - limit)))
    delete next[old];
  return next;
}
