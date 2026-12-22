const { test } = require("node:test");
const assert = require("node:assert/strict");
const load = () => import("../ui/schema.mjs");
const loadEditor = () => import("../ui/editorSchema.mjs");

const catalog = [
  ["Customers", "table"],
  ["orders", "table"],
  ["order_items", "table"],
  ["recent_orders", "view"],
  ["İstanbul_ÖZET", "table"],
];
const reference = (tables, filter) =>
  tables.filter(([name]) => name.toLowerCase().includes(filter.toLowerCase()));
const names = (r) => ({
  count: r.count,
  table: r.table.map((e) => e.name),
  view: r.view.map((e) => e.name),
});

test("filter matches the original case-insensitive substring rule", async () => {
  const { filterRelations } = await load();
  for (const f of ["", "ORD", "order", "orders", "x", "cust", "özet", "_"]) {
    const want = reference(catalog, f);
    const got = filterRelations(catalog, f);
    assert.equal(got.count, want.length, f);
    assert.deepEqual(
      [...got.table, ...got.view].map((e) => e.name).sort(),
      want.map(([n]) => n).sort(),
      f,
    );
  }
});

test("groups keep catalog order and report empty results", async () => {
  const { filterRelations } = await load();
  assert.deepEqual(names(filterRelations(catalog, "order")), {
    count: 3,
    table: ["orders", "order_items"],
    view: ["recent_orders"],
  });
  assert.deepEqual(names(filterRelations(catalog, "zzz")), {
    count: 0,
    table: [],
    view: [],
  });
  assert.equal(filterRelations(undefined, "a"), null);
});

test("narrowing, widening and refresh never reuse stale results", async () => {
  const { filterRelations } = await load();
  const tables = [...catalog];
  assert.equal(filterRelations(tables, "o").count, 4);
  assert.equal(filterRelations(tables, "or").count, 3);
  assert.equal(filterRelations(tables, "ord").count, 3);
  assert.equal(filterRelations(tables, "o").count, 4);
  const refreshed = [...tables, ["order_audit", "table"]];
  assert.equal(filterRelations(refreshed, "ord").count, 4);
  assert.equal(filterRelations(tables, "ord").count, 3);
});

test("unfiltered and repeated filters are referentially stable", async () => {
  const { filterRelations } = await load();
  const tables = [...catalog];
  assert.equal(filterRelations(tables, ""), filterRelations(tables, ""));
  assert.equal(filterRelations(tables, "or"), filterRelations(tables, "OR"));
  assert.ok(Object.isFrozen(filterRelations(tables, "or").table));
});

test("editor schema extension is cached per catalog, engine and db", async () => {
  const { schemaExtension } = await loadEditor();
  let builds = 0;
  const build = (tables, engine, db) => ({ tables, engine, db, n: ++builds });
  const tables = [...catalog];
  const a = schemaExtension(tables, "SQLite", "sample", build);
  assert.equal(schemaExtension(tables, "SQLite", "sample", build), a);
  assert.notEqual(schemaExtension(tables, "SQLite", "other", build), a);
  const refreshed = [...tables];
  const b = schemaExtension(refreshed, "SQLite", "sample", build);
  assert.notEqual(b, a);
  assert.equal(b.tables, refreshed);
  assert.equal(builds, 3);
  assert.deepEqual(schemaExtension(undefined, "SQLite", "x", build).tables, []);
});
test("search matches separate words across identifier separators in any order", async () => {
  const { filterRelations } = await load();
  for (const text of [
    " ORDER items ",
    "items order",
    "order_items",
    "ITEMS  OR",
  ])
    assert.deepEqual(names(filterRelations(catalog, text)).table, [
      "order_items",
    ]);
  assert.equal(filterRelations(catalog, "   ").count, catalog.length);
});

test("matchParts marks every filter word, merging overlaps", async () => {
  const { matchParts } = await load();
  const show = (parts) =>
    parts.map((p) => (p.hit ? "[" + p.text + "]" : p.text)).join("");
  assert.equal(show(matchParts("Order_Items", "item ord")), "[Ord]er_[Item]s");
  assert.equal(show(matchParts("aaaa", "aa")), "[aaaa]");
  assert.equal(show(matchParts("users", "")), "users");
  assert.equal(show(matchParts("users", "zz")), "users");
});
