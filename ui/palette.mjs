// What the command palette lists and how it ranks matches. No React and no
// requests: everything here comes from state the app already holds.
import { commands } from "./preferences.mjs";
import { relationIndex } from "./schema.mjs";
import { address, compatible } from "./navigation.mjs";
import { statusLabel } from "./keepConnected.mjs";
import { environmentLabel } from "./projects.mjs";

// Actions that have a button but no shortcut of their own.
const buttons = {
  files: "SQL files",
  format: "Format SQL",
  outline: "SQL outline",
  refresh: "Refresh schema",
  switchSchema: "Switch schema or database",
  back: "Go back",
  forward: "Go forward",
  sidebar: "Show or hide sidebar",
  theme: "Switch theme",
};
// Other words people type for a command.
const synonyms = {
  settings: "preferences options theme font shortcuts",
  openTab: "create sql editor tab",
  showTabs: "switch go to",
  history: "recent runs",
  findTable: "search views",
  add: "connect database server",
  run: "execute query",
  current: "execute query",
  cancel: "stop interrupt",
  files: "open save load script",
  format: "prettify beautify",
  outline: "statements clauses",
  refresh: "reload tables",
  back: "previous tab",
  forward: "next tab",
  sidebar: "toggle panel",
  theme: "dark light mode appearance",
};
// Long scripts are matched on their opening, like the text shown in the row.
// Query history itself searches the whole text.
const SQL_SEARCHED = 4000;
const SQL_SHOWN = 160;
// Rows drawn per group: a short menu before typing, a longer list after.
const RESTING = 6;
const FOUND = 30;

function item(group, key, title, rest) {
  const lower = title.toLowerCase();
  const { also, ...shown } = rest;
  return {
    id: group + ":" + key,
    group,
    title,
    lower,
    ...shown,
    also: (also ?? []).filter(Boolean).join("\n").toLowerCase(),
  };
}

// `unavailable` maps a command to the reason it cannot run right now.
export function commandItems(keys, unavailable) {
  const labels = [
    ...Object.entries(commands).map(([id, [label]]) => [id, label]),
    ...Object.entries(buttons),
  ];
  return labels
    .filter(([id]) => id !== "palette")
    .map(([id, label]) =>
      item("commands", id, label, {
        value: id,
        key: keys[id] || "",
        reason: unavailable[id] || "",
        also: [synonyms[id]],
      }),
    );
}

// Most recently used first, so Enter on an untouched palette goes back to
// the previous tab.
export function tabItems(tabs, profiles, recent, current) {
  const names = new Map(profiles.map((p) => [p.id, p.name]));
  const place = new Map(recent.map((id, i) => [id, i]));
  const at = (t) => place.get(t.id) ?? recent.length;
  return [...tabs]
    .sort((a, b) => at(a) - at(b))
    .map((t) =>
      item("tabs", t.id, t.title, {
        value: t.id,
        kind: t.table ? t.kind : "query",
        detail: names.get(t.db) ?? "",
        current: t.id === current,
        also: [names.get(t.db)],
      }),
    );
}

export function relationItems(profile) {
  return (relationIndex(profile.tables)?.entries ?? []).map(
    ({ name, kind, lower }) => ({
      id: "relations:" + name,
      group: "relations",
      title: name,
      lower,
      value: { db: profile.id, name, kind },
      kind,
      detail: kind === "view" ? "View" : "",
      also: "",
    }),
  );
}

export function connectionItems(profiles, current) {
  return profiles.map((p) =>
    item("connections", p.id, p.name, {
      value: p.id,
      engine: p.provider ?? p.engine,
      detail: [
        environmentLabel(p.environment),
        p.tables ? "Connected" : statusLabel(p),
        address(p),
      ]
        .filter(Boolean)
        .join(" · "),
      current: p.id === current,
      // Reconnecting can open the connection dialog.
      dialog: !p.tables,
      also: [
        address(p),
        p.provider,
        p.engine,
        p.project,
        environmentLabel(p.environment),
      ],
    }),
  );
}

// The latest run of each distinct query, newest first.
export function historyItems(history, profiles) {
  const seen = new Set();
  const byId = new Map(profiles.map((p) => [p.id, p]));
  return history.flatMap((run) => {
    const key = run.db + "\n" + run.sql;
    if (seen.has(key)) return [];
    seen.add(key);
    const source = byId.get(run.db);
    const sql = run.sql.slice(0, SQL_SEARCHED).replace(/\s+/g, " ").trim();
    return [
      item("history", run.id, sql.slice(0, SQL_SHOWN), {
        value: run,
        status: run.status,
        detail: run.name,
        reason: compatible(run, source)
          ? ""
          : source
            ? "Connection details changed"
            : "Connection removed",
        dialog: !source?.tables,
        also: [sql, run.name, run.title],
      }),
    ];
  });
}

const letter = /[\p{L}\p{N}]/u;
function wordStart(title, at) {
  if (at === 0 || !letter.test(title[at - 1])) return true;
  // orderItems: the capital starts a word.
  return /\p{Ll}/u.test(title[at - 1]) && /\p{Lu}/u.test(title[at]);
}
// The starts of a name's words, typed together: "cuor" finds
// customer_orders. Each letter follows the last one or begins a later word.
function initials(title, lower, word, from = 0) {
  for (let at = from; at < lower.length; at++) {
    if (lower[at] !== word[0] || !wordStart(title, at)) continue;
    let run = 1;
    while (run < word.length && lower[at + run] === word[run]) run++;
    if (run === word.length) return true;
    for (; run > 0; run--)
      if (initials(title, lower, word.slice(run), at + run)) return true;
  }
  return false;
}
function wordScore(entry, word) {
  const { title, lower, also, group } = entry;
  let inside = false;
  for (
    let at = lower.indexOf(word);
    at >= 0;
    at = lower.indexOf(word, at + 1)
  ) {
    if (wordStart(title, at)) return 2;
    inside = true;
  }
  if (inside) return 3;
  if (also.includes(word)) return 4;
  // Whole queries hold too many words for this to mean anything.
  if (group !== "history" && word.length > 2 && initials(title, lower, word))
    return 5;
  return Infinity;
}
// Lower is better; Infinity is no match. Every word must match something,
// in any order, like the table search in the sidebar.
export function score(entry, text) {
  if (entry.lower === text) return 0;
  if (entry.lower.startsWith(text)) return 1;
  const words = text.split(/\s+/);
  let total = 0;
  for (const word of words) total += wordScore(entry, word);
  return total / words.length;
}

const order = [
  ["tabs", "Open tabs"],
  ["relations", "Tables and views"],
  ["commands", "Commands"],
  ["connections", "Connections"],
  ["history", "Query history"],
];

// `">"` at the start searches commands alone.
export function readSearch(raw) {
  const text = raw.trim().toLowerCase();
  return text.startsWith(">")
    ? { only: "commands", text: text.slice(1).trim() }
    : { only: null, text };
}

// Groups `[{ id, label, total, items }]` with the best match first. Items
// that cannot be used are left out until something is typed, then sink below
// the ones that can.
export function searchPalette(items, raw) {
  const { only, text } = readSearch(raw);
  const groups = order.map(([id, label], place) => ({
    id,
    label,
    place,
    found: [],
  }));
  const byId = new Map(groups.map((g) => [g.id, g]));
  for (const entry of items) {
    if (only && entry.group !== only) continue;
    if (!text) {
      if (!entry.reason && !(entry.group === "tabs" && entry.current))
        byId.get(entry.group).found.push({ entry, rank: 0 });
      continue;
    }
    const rank = score(entry, text);
    if (rank < Infinity)
      byId
        .get(entry.group)
        .found.push({ entry, rank: rank + (entry.reason ? 100 : 0) });
  }
  const limit = only ? Infinity : text ? FOUND : RESTING;
  return groups
    .filter((g) => g.found.length)
    .map((g) => {
      if (text)
        g.found.sort(
          (a, b) =>
            a.rank - b.rank ||
            // The closest name first. Tabs and runs stay newest first.
            (g.id === "relations"
              ? a.entry.title.length - b.entry.title.length
              : 0),
        );
      return g;
    })
    .sort((a, b) => a.found[0].rank - b.found[0].rank || a.place - b.place)
    .map(({ id, label, found }) => ({
      id,
      label,
      total: found.length,
      items: found.slice(0, limit).map((f) => f.entry),
    }));
}

// The entry `step` places from `current`, wrapping, over usable rows only.
export function moveActive(usable, current, step) {
  if (!usable.length) return undefined;
  const at = usable.indexOf(current) + step;
  return usable[((at % usable.length) + usable.length) % usable.length];
}
