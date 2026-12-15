// Precomputed, cached views of a catalog (`[[name, kind], ...]`) so the
// sidebar does not lowercase and regroup every relation on each render.
// Caches are keyed by the catalog array itself: a refresh produces a new
// array, so invalidation follows the existing catalog revision flow.
const KINDS = Object.freeze(["table", "view"]);
const indexes = new WeakMap();

function build(tables) {
  const entries = Object.freeze(
    tables.map(([name, kind]) =>
      Object.freeze({ name, kind, lower: String(name).toLowerCase() }),
    ),
  );
  return Object.freeze({
    entries,
    all: Object.freeze({ ...group(entries), entries }),
    cache: new Map(),
  });
}

function group(entries) {
  const byKind = Object.fromEntries(
    KINDS.map((kind) => [
      kind,
      Object.freeze(entries.filter((e) => e.kind === kind)),
    ]),
  );
  return Object.freeze({ count: entries.length, ...byKind });
}

export function relationIndex(tables) {
  if (!Array.isArray(tables)) return null;
  let index = indexes.get(tables);
  if (!index) {
    index = build(tables);
    indexes.set(tables, index);
  }
  return index;
}

// All space-separated terms must occur in the name, in any order.
// Returns `{ count, table: [...], view: [...] }` with entries `{ name, kind }`.
// Only the most recent filter per catalog is memoized; narrowing a filter
// (typing more characters) searches the previous result instead of the
// whole catalog.
export function filterRelations(tables, filter) {
  const index = relationIndex(tables);
  if (!index) return null;
  const needle = (filter ?? "").trim().toLowerCase();
  if (!needle) return index.all;
  const hit = index.cache.get(needle);
  if (hit) return hit;
  const previous = [...index.cache.entries()].find(([key]) =>
    needle.includes(key),
  );
  const pool = previous ? previous[1].entries : index.entries;
  const words = needle.split(/\s+/);
  const entries = pool.filter((e) =>
    words.every((word) => e.lower.includes(word)),
  );
  const result = Object.freeze({
    ...group(entries),
    entries: Object.freeze(entries),
  });
  index.cache.clear();
  index.cache.set(needle, result);
  return result;
}

export const relationKinds = KINDS;
