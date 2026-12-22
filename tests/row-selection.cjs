const { test } = require("node:test");
const assert = require("node:assert/strict");
const load = () => import("../ui/rowSelection.mjs");
const rows = [["a"], ["b"], ["c"], ["d"]];

test("a plain pick replaces the selection", async () => {
  const { noRows, pickRow, pickedRows } = await load();
  const first = pickRow(noRows, rows, rows[0]);
  const next = pickRow(first, rows, rows[2]);
  assert.deepEqual(pickedRows(next, rows), [["c"]]);
  assert.equal(noRows.rows.size, 0);
});

test("a range extends either way from the same anchor", async () => {
  const { noRows, pickRow, pickedRows } = await load();
  const anchor = pickRow(noRows, rows, rows[1]);
  const down = pickRow(anchor, rows, rows[3], { range: true });
  assert.deepEqual(pickedRows(down, rows), [["b"], ["c"], ["d"]]);
  const up = pickRow(down, rows, rows[0], { range: true });
  assert.deepEqual(pickedRows(up, rows), [["a"], ["b"]]);
});

test("a range without a visible anchor selects one row", async () => {
  const { noRows, pickRow, pickedRows } = await load();
  const only = pickRow(noRows, rows, rows[2], { range: true });
  assert.deepEqual(pickedRows(only, rows), [["c"]]);
});

test("toggling adds and removes, and copies keep screen order", async () => {
  const { noRows, pickRow, pickedRows } = await load();
  const toggle = { toggle: true };
  const one = pickRow(noRows, rows, rows[3], toggle);
  const two = pickRow(one, rows, rows[0], toggle);
  assert.deepEqual(pickedRows(two, rows), [["a"], ["d"]]);
  assert.deepEqual(pickedRows(pickRow(two, rows, rows[3], toggle), rows), [
    ["a"],
  ]);
});

test("rows with equal values are selected separately", async () => {
  const { noRows, pickRow, pickedRows } = await load();
  const twins = [["x"], ["x"]];
  assert.equal(pickedRows(pickRow(noRows, twins, twins[1]), twins).length, 1);
});

test("select all covers every visible row", async () => {
  const { allRows, pickedRows } = await load();
  assert.equal(pickedRows(allRows(rows), rows).length, 4);
  assert.equal(allRows([]).anchor, null);
});
