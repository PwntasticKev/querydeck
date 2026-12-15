const { test } = require("node:test");
const assert = require("node:assert/strict");
const load = () => import("../ui/tabOrder.mjs");

const a = Object.freeze({ id: "a", db: "one", sql: "select 1" });
const b = Object.freeze({ id: "b", db: "two", busy: true });
const c = Object.freeze({ id: "c", db: "one", table: "orders" });
const tabs = Object.freeze([a, b, c]);

test("moving in either direction or to the end preserves tab objects", async () => {
  const { moveTab } = await load();
  for (const [id, before, expected] of [
    ["c", "a", [c, a, b]],
    ["a", "c", [b, a, c]],
    ["b", null, [a, c, b]],
  ]) {
    const result = moveTab(tabs, id, before);
    assert.notEqual(result, tabs);
    assert.equal(result.length, expected.length);
    expected.forEach((tab, i) => assert.equal(result[i], tab));
  }
});

test("stale drag targets and redundant moves preserve the original array", async () => {
  const { moveTab } = await load();
  for (const [id, before] of [
    ["closed", "b"],
    ["a", "closed"],
    ["a", "a"],
    ["b", "c"],
    ["c", null],
  ])
    assert.equal(moveTab(tabs, id, before), tabs);
  const empty = Object.freeze([]);
  assert.equal(moveTab(empty, "closed", null), empty);
});
