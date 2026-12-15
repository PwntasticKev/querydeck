const { test } = require("node:test");
const assert = require("node:assert/strict");
const load = () => import("../ui/rows.mjs");

const rows = [
  ["1", "Beta", null],
  ["2", "alpha", "x"],
  ["10", "Gamma", "y"],
  ["3", "alpha", null],
];

test("filter is case-insensitive, skips nulls and keeps identity", async () => {
  const { filterRows } = await load();
  assert.equal(filterRows(rows, ""), rows);
  assert.equal(filterRows(rows, null), rows);
  const hit = filterRows(rows, "ALPHA");
  assert.deepEqual(hit, [rows[1], rows[3]]);
  assert.equal(hit[0], rows[1]);
  assert.deepEqual(filterRows(rows, "nope"), []);
});

test("sort is numeric-aware, stable, null-first and non-mutating", async () => {
  const { sortRows } = await load();
  const copy = rows.slice();
  assert.equal(sortRows(rows, null), rows);
  assert.deepEqual(
    sortRows(rows, { i: 0, sign: 1 }).map((r) => r[0]),
    ["1", "2", "3", "10"],
  );
  assert.deepEqual(
    sortRows(rows, { i: 0, sign: -1 }).map((r) => r[0]),
    ["10", "3", "2", "1"],
  );
  // Ties keep original order in both directions, matching Array#sort.
  assert.deepEqual(
    sortRows(rows, { i: 1, sign: 1 }).map((r) => r[0]),
    ["2", "3", "1", "10"],
  );
  assert.deepEqual(
    sortRows(rows, { i: 2, sign: 1 }).map((r) => r[0]),
    ["1", "3", "2", "10"],
  );
  assert.deepEqual(
    sortRows(rows, { i: 2, sign: -1 }).map((r) => r[0]),
    ["10", "2", "1", "3"],
  );
  assert.deepEqual(rows, copy);
});

test("sort matches the previous comparator on large mixed data", async () => {
  const { sortRows } = await load();
  const compare = new Intl.Collator(undefined, { numeric: true }).compare;
  const big = Array.from({ length: 5000 }, (_, i) => [
    String((i * 7919) % 613),
    i % 11 ? "v" + ((i * 31) % 97) : null,
  ]);
  for (const sort of [
    { i: 0, sign: 1 },
    { i: 1, sign: -1 },
  ]) {
    const before = [...big].sort(
      (a, b) =>
        sort.sign * compare(String(a[sort.i] ?? ""), String(b[sort.i] ?? "")),
    );
    assert.deepEqual(sortRows(big, sort), before);
  }
});

test("key and binary guards match grid edit rules", async () => {
  const { keyPairs, keysEditable, isBinary } = await load();
  const pairs = keyPairs(["7", "a"], ["id", "name"], ["id"]);
  assert.deepEqual(pairs, [["id", "7"]]);
  assert.equal(keysEditable(pairs), true);
  assert.equal(keysEditable([["id", null]]), false);
  assert.equal(keysEditable([["id", "<4 binary bytes>"]]), false);
  assert.equal(keysEditable([["id", "a�b"]]), false);
  assert.equal(isBinary("[binary · 4 bytes]"), true);
  assert.equal(isBinary("text"), false);
});

test("restored sorts follow the column name and reject removed columns", async () => {
  const { restoreSort } = await load();
  const saved = { name: "city", i: 1, sign: -1 };
  assert.deepEqual(restoreSort(["city", "status"], saved), { ...saved, i: 0 });
  assert.equal(restoreSort(["name", "status"], saved), null);
  assert.equal(restoreSort(["city", "city"], saved), saved);
});
