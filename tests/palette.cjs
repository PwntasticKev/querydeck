const { test } = require("node:test");
const assert = require("node:assert/strict");
const palette = import("../ui/palette.mjs");
const prefs = import("../ui/preferences.mjs");
const navigation = import("../ui/navigation.mjs");

const shop = {
  id: "shop",
  engine: "PostgreSQL",
  name: "Shop",
  user: "demo",
  host: "db.example",
  port: 5432,
  database: "shop",
  environment: "production",
  tables: [
    ["archived_orders", "table"],
    ["customers", "table"],
    ["customer_orders", "table"],
    ["orders", "table"],
    ["orderItems", "table"],
    ["border_crossings", "table"],
    ["open_orders", "view"],
  ],
};
const old = { ...shop, id: "old", name: "Old box", tables: undefined };
const titles = (groups, id) =>
  groups.find((g) => g.id === id)?.items.map((i) => i.title) ?? [];

test("relations rank exact, prefix, word start, inside, then initials", async () => {
  const { relationItems, searchPalette } = await palette;
  const find = (text) =>
    titles(searchPalette(relationItems(shop), text), "relations");
  assert.deepEqual(find("orders"), [
    "orders",
    "open_orders",
    "archived_orders",
    "customer_orders",
  ]);
  assert.deepEqual(find("order"), [
    "orders",
    "orderItems",
    "open_orders",
    "archived_orders",
    "customer_orders",
    "border_crossings",
  ]);
  assert.deepEqual(find("ITEMS"), ["orderItems"]);
  assert.deepEqual(find("cuor"), ["customer_orders"]);
  // Words match in any order, and all of them have to match.
  assert.deepEqual(find("ord cust"), ["customer_orders"]);
  assert.deepEqual(find("orders nope"), []);
});

test("the group holding the best match comes first", async () => {
  const { relationItems, commandItems, searchPalette } = await palette;
  const { defaults } = await prefs;
  const items = [...relationItems(shop), ...commandItems(defaults, {})];
  assert.equal(searchPalette(items, "customers")[0].id, "relations");
  const [first] = searchPalette(items, "zoom in");
  assert.equal(first.id, "commands");
  assert.equal(first.items[0].title, "Zoom in");
  // Other words for a command find it too.
  assert.ok(
    titles(searchPalette(items, "preferences"), "commands").includes(
      "Open settings",
    ),
  );
});

test("commands show the current shortcut, and unavailable ones say why", async () => {
  const { commandItems, searchPalette } = await palette;
  const { defaults, commands } = await prefs;
  const keys = { ...defaults, history: "Shift+Y", add: "" };
  const items = commandItems(keys, { cancel: "No query is running" });
  const of = (id) => items.find((i) => i.value === id);
  assert.equal(of("history").key, "Shift+Y");
  assert.equal(of("add").key, "");
  assert.equal(of("palette"), undefined, "the palette does not list itself");
  for (const id of Object.keys(commands))
    if (id !== "palette") assert.ok(of(id), id);
  // Left out at rest, explained and last once searched for.
  const resting = searchPalette(items, ">")[0].items;
  assert.ok(!resting.includes(of("cancel")));
  assert.ok(resting.length > 10, "> lists every command");
  const found = searchPalette(items, "query").at(0).items;
  assert.equal(found.at(-1), of("cancel"));
  assert.equal(found.at(-1).reason, "No query is running");
});

test("a > prefix searches commands alone", async () => {
  const { relationItems, commandItems, searchPalette } = await palette;
  const { defaults } = await prefs;
  const items = [
    ...relationItems({ ...shop, tables: [["settings", "table"]] }),
    ...commandItems(defaults, {}),
  ];
  assert.deepEqual(
    searchPalette(items, "> settings").map((g) => g.id),
    ["commands"],
  );
});

test("tabs list the most recent first and skip the current one at rest", async () => {
  const { tabItems, searchPalette } = await palette;
  const tabs = [
    { id: "1", db: "shop", title: "Query 1", sql: "" },
    { id: "2", db: "shop", title: "orders", table: "orders", kind: "table" },
    { id: "3", db: "old", title: "Query 3", sql: "" },
  ];
  const items = tabItems(tabs, [shop, old], ["1", "3", "2"], "1");
  assert.deepEqual(titles(searchPalette(items, ""), "tabs"), [
    "Query 3",
    "orders",
  ]);
  assert.deepEqual(titles(searchPalette(items, "query"), "tabs"), [
    "Query 1",
    "Query 3",
  ]);
  assert.deepEqual(titles(searchPalette(items, "old box"), "tabs"), [
    "Query 3",
  ]);
});

test("connections match on environment and address without listing secrets", async () => {
  const { connectionItems, searchPalette } = await palette;
  const items = connectionItems(
    [shop, { ...old, password: "hunter2" }],
    "shop",
  );
  assert.equal(
    items[0].detail,
    "Production · Connected · demo@db.example:5432 / shop",
  );
  assert.ok(items[0].current && !items[0].dialog && items[1].dialog);
  assert.equal(
    titles(searchPalette(items, "production"), "connections").length,
    2,
  );
  assert.ok(!JSON.stringify(items).includes("hunter2"));
  const lost = { ...old, retired: true, lost: { notes: [] } };
  assert.match(connectionItems([lost], "shop")[0].detail, /Connection lost/);
});

test("history lists each query once and explains runs it cannot reopen", async () => {
  const { historyItems, searchPalette } = await palette;
  const { entry } = await navigation;
  const tab = { id: "1", title: "Query 1" };
  const run = (id, p, sql) => entry(id, p, tab, sql);
  const items = historyItems(
    [
      run(4, shop, "select *\n  from orders"),
      run(3, shop, "delete from orders"),
      run(2, shop, "select *\n  from orders"),
      run(1, { ...shop, id: "gone" }, "select 1"),
      run(0, { ...shop, host: "elsewhere" }, "select 2"),
    ],
    [shop],
  );
  assert.deepEqual(
    items.map((i) => [i.value.id, i.title, i.reason]),
    [
      [4, "select * from orders", ""],
      [3, "delete from orders", ""],
      [1, "select 1", "Connection removed"],
      [0, "select 2", "Connection details changed"],
    ],
  );
  assert.equal(items[0].value.sql, "select *\n  from orders");
  assert.equal(titles(searchPalette(items, ""), "history").length, 2);
  // Initials would match nearly every long query.
  assert.deepEqual(searchPalette(items, "sfo"), []);
});

test("moving wraps at both ends and copes with an empty list", async () => {
  const { moveActive } = await palette;
  const list = ["a", "b", "c"];
  assert.equal(moveActive(list, "c", 1), "a");
  assert.equal(moveActive(list, "a", -1), "c");
  assert.equal(moveActive([], undefined, 1), undefined);
});

test("1,000 relations search well inside a frame and draw a capped list", async () => {
  const { relationItems, searchPalette } = await palette;
  const tables = Array.from({ length: 1000 }, (_, i) => [
    "warehouse_inventory_snapshot_" + i,
    "table",
  ]);
  const items = relationItems({ ...shop, tables });
  const searches = ["w", "inv", "snap 99", "wis", "nothing here"];
  const times = [];
  for (let i = 0; i < 40; i++)
    for (const text of searches) {
      const start = performance.now();
      searchPalette(items, text);
      times.push(performance.now() - start);
    }
  times.sort((a, b) => a - b);
  const median = times[times.length / 2];
  assert.ok(median < 8, "median search took " + median.toFixed(2) + " ms");
  const [group] = searchPalette(items, "inv");
  assert.equal(group.total, 1000);
  assert.equal(group.items.length, 30);
  assert.equal(searchPalette(items, "")[0].items.length, 6);
});
