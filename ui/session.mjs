// Query tabs and history survive a restart. Only drafts are kept: results,
// table tabs and anything tied to a live connection are left behind, and a
// tab only comes back if its connection is still saved.

const MAX_TABS = 50;
const MAX_SQL = 200_000;
const MAX_HISTORY = 100;

const text = (value, max = MAX_SQL) =>
  typeof value === "string" && value.length <= max ? value : null;

export function snapshotSession(tabs, current) {
  const drafts = tabs
    .filter((t) => !t.table)
    .slice(0, MAX_TABS)
    .map(({ id, db, sql, title, savedSql, pinned }) => ({
      id,
      db,
      sql: sql ?? "",
      title,
      ...(savedSql !== undefined && { savedSql }),
      ...(pinned && { pinned: true }),
    }));
  return {
    tabs: drafts,
    current: drafts.some((t) => t.id === current) ? current : null,
  };
}

// Returns plain tab fields; the caller adds refs. Unknown connections and
// malformed entries are dropped rather than trusted.
export function restoreSession(raw, knownDbs) {
  const known = new Set(knownDbs);
  const seen = new Set();
  const tabs = [];
  for (const t of Array.isArray(raw?.tabs) ? raw.tabs : []) {
    const id = text(t?.id, 40);
    const sql = text(t?.sql);
    const title = text(t?.title, 200);
    if (!id || seen.has(id) || sql === null || !title) continue;
    if (typeof t.db !== "string" || !known.has(t.db)) continue;
    seen.add(id);
    const savedSql = text(t.savedSql);
    tabs.push({
      id,
      db: t.db,
      sql,
      title,
      ...(savedSql !== null && { savedSql }),
      ...(t.pinned === true && { pinned: true }),
    });
    if (tabs.length === MAX_TABS) break;
  }
  const current = tabs.some((t) => t.id === raw?.current)
    ? raw.current
    : (tabs.at(-1)?.id ?? null);
  return { tabs, current };
}

// Tab ids are counters. New tabs must start above every restored id.
export function highestId(ids) {
  return ids.reduce((max, id) => {
    const n = Number(id);
    return Number.isSafeInteger(n) && n > max ? n : max;
  }, 0);
}

export function snapshotHistory(history) {
  return history.slice(0, MAX_HISTORY);
}

// A run that was still going when the app quit never finished.
export function restoreHistory(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item) =>
        item &&
        Number.isSafeInteger(item.id) &&
        typeof item.db === "string" &&
        text(item.sql) !== null &&
        Number.isFinite(item.started),
    )
    .slice(0, MAX_HISTORY)
    .map((item) =>
      item.status === "Running"
        ? { ...item, status: "Cancelled", error: "QueryDeck closed first." }
        : item,
    );
}
