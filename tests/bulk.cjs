const { test } = require("node:test");
const assert = require("node:assert/strict");
const load = () => import("../ui/closePlan.mjs");

const draft = Object.freeze({ id: "7", db: "a", sql: "select 'café'" });
const table = Object.freeze({ id: "3", db: "a", table: "orders" });
const other = Object.freeze({ id: "1", db: "b", table: "orders" });
const saved = Object.freeze({
  id: "2",
  db: "b",
  sql: "select 1",
  savedSql: "select 1",
});
const pin = Object.freeze({ ...draft, id: "4", pinned: true });
const busy = Object.freeze({ ...draft, id: "5", busy: true });
const tabs = Object.freeze([draft, pin, table, busy, other, saved]);

test("side closures follow visual order and the clicked tab across connections", async () => {
  const { closePlan } = await load();
  const left = closePlan(tabs, other.id, "left", draft.id);
  assert.deepEqual(left.closing, [draft, table]);
  assert.deepEqual(left.dirty, [draft]);
  assert.deepEqual(left.kept, [pin, busy, other, saved]);
  assert.equal(left.next, other);

  const right = closePlan(tabs, table.id, "right", draft.id);
  assert.deepEqual(right.closing, [other, saved]);
  assert.deepEqual(right.kept, [draft, pin, table, busy]);
  assert.deepEqual(right.dirty, []);
  assert.equal(right.next, draft);
});

test("close others retains the anchor and skips pinned or running drafts", async () => {
  const { closePlan } = await load();
  const result = closePlan(tabs, table.id, "others", saved.id);
  assert.deepEqual(result.closing, [draft, other, saved]);
  assert.deepEqual(result.kept, [pin, table, busy]);
  assert.deepEqual(result.dirty, [draft]);
  assert.equal(result.next, table);
});

test("close all keeps protected tabs and flags only changed nonblank SQL", async () => {
  const { closePlan } = await load();
  const blank = { id: "8", db: "b", sql: "  \n " };
  const edited = { ...saved, id: "9", sql: "select 2" };
  const result = closePlan([...tabs, blank, edited], table.id, "all", table.id);
  assert.deepEqual(result.kept, [pin, busy]);
  assert.deepEqual(result.closing, [draft, table, other, saved, blank, edited]);
  assert.deepEqual(result.dirty, [draft, edited]);
  assert.equal(result.next, busy);
  const empty = closePlan([draft, saved], draft.id, "all", saved.id);
  assert.deepEqual(empty.kept, []);
  assert.equal(empty.next, undefined);
});

test("single close allows pins, blocks busy tabs and chooses a neighbor", async () => {
  const { closePlan } = await load();
  const single = closePlan(tabs, pin.id, "one", pin.id);
  assert.deepEqual(single.closing, [pin]);
  assert.deepEqual(single.dirty, [pin]);
  assert.equal(single.next, table);
  assert.equal(closePlan(tabs, saved.id, "one", saved.id).next, other);
  assert.deepEqual(closePlan(tabs, busy.id, "one", busy.id).closing, []);
});

test("stale anchors and empty sides never close unrelated tabs", async () => {
  const { closePlan } = await load();
  for (const mode of ["all", "others", "one", "left", "right"]) {
    const result = closePlan(tabs, "gone", mode, other.id);
    assert.deepEqual(result.closing, []);
    assert.deepEqual(result.kept, tabs);
    assert.deepEqual(result.dirty, []);
    assert.equal(result.next, other);
    assert.equal(closePlan([], "gone", mode, "gone").next, undefined);
  }
  assert.deepEqual(closePlan(tabs, draft.id, "left", draft.id).closing, []);
  assert.deepEqual(closePlan(tabs, saved.id, "right", saved.id).closing, []);
});

test("clearing a saved script still needs confirmation", async () => {
  const { closePlan } = await load();
  const cleared = { ...saved, sql: "" };
  assert.deepEqual(closePlan([cleared], cleared.id, "all", cleared.id).dirty, [
    cleared,
  ]);
});
