const test = require("node:test");
const assert = require("node:assert/strict");
const load = import("../ui/columnWindow.mjs");

test("only columns near the viewport are mounted, and gaps add up", async () => {
  const { mountedColumns, offsetsOf } = await load;
  const shown = Array.from({ length: 200 }, (_, i) => i);
  const offsets = offsetsOf(
    shown,
    shown.map(() => 100),
  );
  const out = mountedColumns(shown, offsets, 5000, 1000, [2, 199]);
  assert.deepEqual(out.slice(0, 4), [-2, 2, -41, 44]);
  assert.deepEqual(out.slice(-3), [65, -133, 199]);
  const total = out.reduce((n, at) => n + (at < 0 ? -at : 1), 0);
  assert.equal(total, 200);
});

test("hidden columns take no space and never mount", async () => {
  const { mountedColumns, offsetsOf } = await load;
  const shown = [0, 2, 3];
  const offsets = offsetsOf(shown, [50, 999, 60, 70]);
  assert.deepEqual(offsets, [0, 50, 110, 180]);
  assert.deepEqual(mountedColumns(shown, offsets, 0, 100, [1]), shown);
});

test("text widths add up characters, share a digit width and stop at a limit", async () => {
  const { textMeasurer } = await load;
  const asked = [];
  const measure = textMeasurer((char) => {
    asked.push(char);
    return char === "1" ? 4 : 7;
  });
  assert.equal(measure("111"), 21);
  assert.equal(measure("aaaa"), 28);
  assert.equal(asked.filter((c) => c === "a").length, 1);
  assert.equal(measure("a".repeat(1e6), 50), 50);
});

test("a column fits its heading, its widest value and no more than the cell limit", async () => {
  const { naturalWidths, textMeasurer } = await load;
  const cell = textMeasurer(() => 10);
  const widths = naturalWidths({
    columns: ["a_long_heading", "b", "c", "d"],
    rows: [
      ["x", "wide value", "y".repeat(500), null],
      ["x", "v", "y", "one\ntwo\nthree"],
    ],
    cell,
    head: cell,
    sorted: 1,
  });
  assert.equal(widths[0], 14 * 10 + 22 + 30);
  assert.equal(widths[1], 10 * 10 + 30);
  assert.equal(widths[2], 461);
  assert.equal(widths[3], 3 * 10 + 18 + 8 * 10 + 30);
});
