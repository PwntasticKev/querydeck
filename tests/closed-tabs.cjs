const test = require("node:test");
const assert = require("node:assert/strict");

test("closed tabs keep their SQL and position, newest last", async () => {
  const { rememberClosed, takeClosed } = await import("../ui/closedTabs.mjs");
  const tabs = [
    { id: "1", db: "a", sql: "select 1", title: "One" },
    { id: "2", db: "b", table: "users", kind: "table", title: "users" },
    { id: "3", db: "a", sql: "select 3", title: "Three", savedSql: "x" },
  ];
  let stack = rememberClosed([], tabs, [tabs[0]]);
  stack = rememberClosed(stack, tabs, [tabs[1], tabs[2]]);
  assert.deepEqual(
    stack.map((s) => [s.title, s.index]),
    [
      ["One", 0],
      ["users", 1],
      ["Three", 2],
    ],
  );
  assert.equal(stack[2].savedSql, "x");
  // Connection b is closed: skip its tab and leave it in the stack.
  const first = takeClosed(stack, (db) => db === "a");
  assert.equal(first.entry.title, "Three");
  const second = takeClosed(first.rest, (db) => db === "a");
  assert.equal(second.entry.title, "One");
  assert.deepEqual(
    second.rest.map((s) => s.title),
    ["users"],
  );
  assert.equal(takeClosed(second.rest, () => false).entry, null);
});

test("the stack keeps only the newest entries", async () => {
  const { rememberClosed } = await import("../ui/closedTabs.mjs");
  const tabs = Array.from({ length: 5 }, (_, i) => ({
    id: String(i),
    db: "a",
    sql: "",
    title: "T" + i,
  }));
  const stack = rememberClosed([], tabs, tabs, 3);
  assert.deepEqual(
    stack.map((s) => s.title),
    ["T2", "T3", "T4"],
  );
});
