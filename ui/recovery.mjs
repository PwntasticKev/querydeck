// Keeps a damaged or crashing session from being lost or from stopping every
// launch. While a session is being restored a mark is stored, and it is
// cleared once the window works. If the next launch still finds the mark, it
// asks before restoring again. Anything not restored is set aside under its
// own key until the user deletes it.

const MARK = "restoring";
const ASIDE = "setAside:";
const KEYS = ["session", "history"];

const parse = (raw) => {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};
const hasText = (value) => typeof value === "string" && !!value.trim();

export const unfinishedRestore = (storage) => storage.getItem(MARK) !== null;
export function beginRestore(storage) {
  try {
    if (KEYS.some((key) => storage.getItem(key) !== null))
      storage.setItem(MARK, "1");
  } catch {
    // Full storage: carry on without the safety mark.
  }
}
export const finishRestore = (storage) => storage.removeItem(MARK);

function freeKey(storage, now) {
  let at = now;
  while (storage.getItem(ASIDE + at) !== null) at++;
  return ASIDE + at;
}

// Moves the saved session and history out of the way, exactly as stored.
// Returns false, with everything put back, if storage refuses.
export function setAside(storage, now = Date.now()) {
  const saved = Object.fromEntries(
    KEYS.map((key) => [key, storage.getItem(key)]).filter(
      ([, raw]) => raw !== null,
    ),
  );
  if (!Object.keys(saved).length) return true;
  // Storage may not have room for two copies, so free the space first.
  for (const key of Object.keys(saved)) storage.removeItem(key);
  try {
    storage.setItem(freeKey(storage, now), JSON.stringify(saved));
    return true;
  } catch {
    for (const [key, raw] of Object.entries(saved)) storage.setItem(key, raw);
    return false;
  }
}

const unreadable = (raw) =>
  hasText(raw) && raw.trim() !== "null" && parse(raw) === null;

// The app is about to save the restored tabs and history over the stored
// ones. Set aside any SQL that did not make it back and anything unreadable.
// Returns whether something was kept.
export function keepUnrestored(storage, restored, now = Date.now()) {
  const session = storage.getItem("session");
  const history = storage.getItem("history");
  const tabs = parse(session)?.tabs;
  const lost = (Array.isArray(tabs) ? tabs : []).filter(
    (t) =>
      hasText(t?.sql) &&
      !restored.tabs.some((r) => r.id === t.id && r.sql === t.sql),
  );
  const kept = {
    ...(unreadable(session)
      ? { session }
      : lost.length && { session: JSON.stringify({ tabs: lost }) }),
    ...(unreadable(history) && { history }),
  };
  if (!Object.keys(kept).length) return false;
  try {
    // Shrink the session first, in case storage is nearly full.
    if (kept.session) storage.setItem("session", JSON.stringify(restored));
    if (kept.history) storage.removeItem("history");
    storage.setItem(freeKey(storage, now), JSON.stringify(kept));
    return true;
  } catch {
    if (kept.session) storage.setItem("session", session);
    if (kept.history) storage.setItem("history", history);
    return false;
  }
}

function readAside(key, raw) {
  const saved = parse(raw);
  const session = parse(saved?.session);
  const history = parse(saved?.history);
  const tabs = (Array.isArray(session?.tabs) ? session.tabs : []).filter((t) =>
    hasText(t?.sql),
  );
  const runs = (Array.isArray(history) ? history : []).filter((h) =>
    hasText(h?.sql),
  );
  // Text that cannot be read as a session is still handed back as it is.
  const raws = [saved?.session, saved?.history].filter(unreadable);
  return { key, at: Number(key.slice(ASIDE.length)), tabs, runs, raws };
}

export function listAside(storage) {
  const keys = Array.from({ length: storage.length }, (_, i) =>
    storage.key(i),
  ).filter((key) => key?.startsWith(ASIDE));
  return keys
    .map((key) => readAside(key, storage.getItem(key)))
    .sort((a, b) => b.at - a.at);
}
export function dropAside(storage, key) {
  if (key.startsWith(ASIDE)) storage.removeItem(key);
}

const label = (value) => String(value ?? "Query").replace(/\s+/g, " ");
export function asideText({ tabs, runs, raws }) {
  return [
    ...tabs.map((t) => `-- ${label(t.title)}\n${t.sql}`),
    ...runs.map((h) => `-- Query history: ${label(h.title)}\n${h.sql}`),
    ...raws,
  ].join("\n\n");
}
