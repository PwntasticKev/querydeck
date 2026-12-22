const { test } = require("node:test");
const assert = require("node:assert/strict");
const load = () => import("../ui/cellRange.mjs");
const columns = ["id", "name", "note"];
const rows = [
  ["1", "Ada", "a\tb"],
  ["2", "Lin", null],
  ["3", "Bo", 'say "hi"'],
];

test("a range is the rectangle between anchor and focus in either direction", async () => {
  const { startRange, extendRange, bounds, cellCount, inRange } = await load();
  const down = extendRange(startRange([0, 0]), [2, 1]);
  const up = extendRange(startRange([2, 1]), [0, 0]);
  assert.deepEqual(bounds(down), bounds(up));
  assert.deepEqual(bounds(down), { top: 0, bottom: 2, left: 0, right: 1 });
  assert.equal(cellCount(down), 6);
  assert.equal(cellCount(null), 0);
  assert.equal(cellCount(down, new Set([1, 4])), 3);
  assert.ok(inRange(up, 1, 1));
  assert.ok(!inRange(up, 1, 2));
  assert.ok(!inRange(null, 0, 0));
});

test("extending keeps the anchor, and with no range it starts one", async () => {
  const { startRange, extendRange } = await load();
  const range = extendRange(extendRange(startRange([1, 1]), [2, 2]), [0, 0]);
  assert.deepEqual(range.anchor, [1, 1]);
  assert.deepEqual(range.focus, [0, 0]);
  assert.deepEqual(extendRange(null, [2, 0]), {
    anchor: [2, 0],
    focus: [2, 0],
  });
});

test("arrow moves clamp to the grid and collapse unless extending", async () => {
  const { startRange, moveFocus } = await load();
  const all = [0, 1, 2];
  const at = startRange([0, 0]);
  assert.deepEqual(moveFocus(at, -1, -1, 3, all, false), startRange([0, 0]));
  const grown = moveFocus(
    moveFocus(at, 1, 0, 3, all, true),
    0,
    5,
    3,
    all,
    true,
  );
  assert.deepEqual(grown, { anchor: [0, 0], focus: [1, 2] });
  assert.deepEqual(moveFocus(grown, 1, 0, 3, all, false), startRange([2, 2]));
});

test("moves step over hidden columns and jump to edges", async () => {
  const { startRange, moveFocus } = await load();
  const shown = [0, 2, 3];
  assert.deepEqual(
    moveFocus(startRange([1, 0]), 0, 1, 5, shown, false).focus,
    [1, 2],
  );
  assert.deepEqual(
    moveFocus(startRange([1, 3]), 0, -1, 5, shown, false).focus,
    [1, 2],
  );
  const corner = moveFocus(
    startRange([1, 2]),
    Infinity,
    Infinity,
    5,
    shown,
    true,
  );
  assert.deepEqual(corner, { anchor: [1, 2], focus: [4, 3] });
  assert.deepEqual(
    moveFocus(startRange([3, 3]), -Infinity, -Infinity, 5, shown, false).focus,
    [0, 0],
  );
});

test("a column range covers every shown row and none when empty", async () => {
  const { columnRange, bounds } = await load();
  assert.deepEqual(bounds(columnRange(2, 3)), {
    top: 0,
    bottom: 2,
    left: 2,
    right: 2,
  });
  assert.equal(columnRange(0, 0), null);
});

test("copies keep the block's shape and quote awkward values", async () => {
  const { startRange, extendRange, rangeTsv } = await load();
  assert.equal(rangeTsv(startRange([0, 1]), columns, rows), "Ada");
  assert.equal(rangeTsv(startRange([1, 2]), columns, rows), "");
  const block = extendRange(startRange([0, 1]), [2, 2]);
  assert.equal(
    rangeTsv(block, columns, rows),
    'Ada\t"a\tb"\nLin\t\nBo\t"say ""hi"""',
  );
  assert.equal(
    rangeTsv(startRange([0, 0]), columns, rows, { headers: true }),
    "id\n1",
  );
});

test("hidden columns stay out of copies and headings", async () => {
  const { startRange, extendRange, rangeTsv, rangeValues } = await load();
  const block = extendRange(startRange([0, 0]), [1, 2]);
  const hidden = new Set([1]);
  assert.deepEqual(rangeValues(block, rows, hidden), [
    ["1", "a\tb"],
    ["2", null],
  ]);
  assert.equal(
    rangeTsv(block, columns, rows, { headers: true, hidden }),
    'id\tnote\n1\t"a\tb"\n2\t',
  );
});

test("IN lists drop nulls and repeats and quote for the engine", async () => {
  const { inList } = await load();
  assert.equal(inList(["1", "2", "1", null], "SQLite"), "('1', '2')");
  assert.equal(inList(["O'Hara", "a\\b"], "MySQL"), "('O''Hara', 'a\\\\b')");
  assert.throws(() => inList([null], "PostgreSQL"), /only null/);
});

test("summaries add numbers and only count anything else", async () => {
  const { summarize } = await load();
  assert.deepEqual(
    summarize([
      ["1", "2.5"],
      [null, "-0.5"],
    ]),
    {
      count: 3,
      distinct: 3,
      sum: 3,
      average: 1,
      min: -0.5,
      max: 2.5,
      median: 1,
    },
  );
  assert.equal(summarize([["4", "1", "3", "2"]]).median, 2.5);
  assert.deepEqual(summarize([["1", "Ada", "Ada"]]), { count: 3, distinct: 2 });
  assert.deepEqual(summarize([[null]]), { count: 0, distinct: 0 });
});

test("block size names rows and columns for a rectangle", async () => {
  const { blockSize, cellCount } = await load();
  const block = { anchor: [3, 0], focus: [1, 3] };
  assert.equal(blockSize(block, cellCount(block)), "12 cells (3 × 4)");
  // A hidden column drops out of the shape.
  assert.equal(
    blockSize(block, cellCount(block, new Set([2]))),
    "9 cells (3 × 3)",
  );
  const line = { anchor: [0, 0], focus: [4, 0] };
  assert.equal(blockSize(line, cellCount(line)), "5 cells");
});
