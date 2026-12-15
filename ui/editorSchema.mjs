// Memoizes the editor's schema/completion extension per catalog array.
// A catalog refresh yields a new array (see app.jsx refresh), which drops
// the old entry, so table-name and column completion never outlive the
// catalog they were built from.
const cache = new WeakMap();
const EMPTY = Object.freeze([]);

export function schemaExtension(tables, engine, db, build) {
  const catalog = Array.isArray(tables) ? tables : EMPTY;
  const key = engine + "\u0000" + db;
  const byKey = cache.get(catalog) ?? new Map();
  if (!cache.has(catalog)) cache.set(catalog, byKey);
  if (!byKey.has(key)) byKey.set(key, build(catalog, engine, db));
  return byKey.get(key);
}
