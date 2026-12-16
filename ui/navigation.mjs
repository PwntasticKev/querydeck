// Keep only tab IDs. Navigating backwards changes recency without erasing
// the forward branch. Closed tabs are skipped when resolving a destination.
const limit = 100;
function at(route, id) {
  return {
    ...route,
    current: id,
    recent: [id, ...route.recent.filter((x) => x !== id)].slice(0, limit),
  };
}
export function visit(route = { past: [], future: [], recent: [] }, id) {
  if (route.current === id) return route;
  return at(
    {
      ...route,
      past: route.current ? [route.current, ...route.past].slice(0, limit) : [],
      future: [],
    },
    id,
  );
}
export function step(route, tabs, direction) {
  const [from, to] = direction < 0 ? ["past", "future"] : ["future", "past"];
  const index = route[from].findIndex(
    (id) => id !== route.current && tabs.some((t) => t.id === id),
  );
  if (index < 0) return null;
  return at(
    {
      ...route,
      [from]: route[from].slice(index + 1),
      [to]: [route.current, ...route[to]].slice(0, limit),
    },
    route[from][index],
  );
}
export function resume(route, tabs, db) {
  const available = tabs.filter((t) => t.db === db);
  const recent = route.recent.find((id) => available.some((t) => t.id === id));
  return available.find((t) => t.id === recent) ?? available.at(-1);
}
export function locationFor(p) {
  if (p.engine === "SQLite")
    return p.path && p.path !== ":memory:"
      ? p.path.split(/[\\/]/).at(-1)
      : "In memory";
  return p.scope ?? p.database;
}
export function address(p) {
  return p.engine === "SQLite"
    ? p.path === ":memory:" || !p.path
      ? "In memory"
      : p.path
    : p.user +
        "@" +
        p.host +
        ":" +
        p.port +
        " / " +
        p.database +
        (p.ssh ? " via SSH " + p.ssh.host : "");
}
// The SSH server decides what the database host means, so it is part of
// the destination.
export function identity({
  id,
  engine,
  path,
  user,
  host,
  port,
  database,
  ssh,
}) {
  const fields = [id, engine, path, user, host, port, database];
  if (ssh) fields.push([ssh.host, ssh.port, ssh.user]);
  return JSON.stringify(fields);
}
export function compatible(item, p) {
  return !!p && item.identity === identity(p);
}
export function entry(id, p, tab, sql) {
  return {
    id,
    db: p.id,
    identity: identity(p),
    name: p.name,
    engine: p.engine,
    location: locationFor(p),
    address: address(p),
    tab: tab.id,
    title: tab.title,
    sql,
    started: Date.now(),
    status: "Running",
  };
}
export function append(history, item) {
  const next = [item, ...history];
  if (next.length <= limit) return next;
  const index = next.findLastIndex((row) => !row.pinned);
  return next.filter((_, i) => i !== index);
}
export function finish(history, id, patch) {
  return history.map((item) => (item.id === id ? { ...item, ...patch } : item));
}
export function search(history, text, db, status) {
  const term = text.trim().toLowerCase();
  return history.filter(
    (item) =>
      (db === "all" || item.db === db) &&
      (status === "all" ||
        (status === "Pinned" ? item.pinned : item.status === status)) &&
      (!term ||
        [
          item.name,
          item.location,
          item.address,
          item.title,
          item.engine,
          item.sql,
          item.error,
        ].some((value) => value?.toLowerCase().includes(term))),
  );
}

// Runs are newest first. Keep the first label for each connection.
export function historySources(history) {
  const names = new Map(history.map((x) => [x.db, x.name]).reverse());
  return Array.from(new Set(history.map((x) => x.db)), (id) => [
    id,
    names.get(id),
  ]);
}
