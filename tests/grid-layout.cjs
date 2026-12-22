const { test } = require("node:test");
const assert = require("node:assert/strict");
const load = () => import("../ui/gridLayout.mjs");

test("reading tolerates missing and malformed entries", async () => {
  const { readLayout } = await load();
  const empty = { widths: {}, hidden: [] };
  assert.deepEqual(readLayout(undefined, "k"), empty);
  assert.deepEqual(readLayout({ k: { widths: 3, hidden: "x" } }, "k"), empty);
  assert.deepEqual(
    readLayout({ k: { widths: { a: 90 }, hidden: ["b"] } }, "k"),
    {
      widths: { a: 90 },
      hidden: ["b"],
    },
  );
});

test("writing stores, replaces, removes empty layouts and keys by table", async () => {
  const { writeLayout, layoutKey } = await load();
  const a = layoutKey("db1", "customers");
  assert.notEqual(a, layoutKey("db2", "customers"));
  let all = writeLayout({}, a, { widths: { name: 200 }, hidden: [] });
  assert.deepEqual(all[a], { widths: { name: 200 }, hidden: [] });
  all = writeLayout(all, a, { widths: {}, hidden: ["email"] });
  assert.deepEqual(all[a], { widths: {}, hidden: ["email"] });
  all = writeLayout(all, a, { widths: {}, hidden: [] });
  assert.equal(a in all, false);
});

test("the oldest layouts drop off past the limit", async () => {
  const { writeLayout } = await load();
  let all = {};
  for (const k of ["a", "b", "c"])
    all = writeLayout(all, k, { widths: { x: 1 }, hidden: [] }, 2);
  assert.deepEqual(Object.keys(all), ["b", "c"]);
  all = writeLayout(all, "b", { widths: { x: 2 }, hidden: [] }, 2);
  assert.deepEqual(Object.keys(all), ["c", "b"]);
});
