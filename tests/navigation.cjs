const { test } = require("node:test");
const assert = require("node:assert/strict");
const load = () => import("../ui/navigation.mjs");
const a = { id: "1", db: "a" },
  b = { id: "2", db: "b" },
  c = { id: "3", db: "a" },
  d = { id: "4", db: "d" };
test("navigation skips closed tabs, handles branching and remembers visits independent of creation order", async () => {
  const { visit, step, resume } = await load();
  const tabs = [a, b, c, d];
  const start = [a, b, c, a, b].reduce((s, t) => visit(s, t.id), undefined);
  assert.equal(resume(start, tabs, "a"), a);
  const back = step(start, tabs, -1);
  assert.equal(back.current, a.id);
  assert.equal(step(back, tabs, 1).current, b.id);
  assert.equal(step(back, [a, b, d], -1).current, b.id);
  assert.equal(step(visit(back, d.id), tabs, 1), null);
  assert.equal(resume(back, [c, b], "a"), c);
  assert.equal(resume(back, [a, c], "b"), undefined);
  assert.equal(visit(back, a.id), back);
});
test("history matches SQL, source, status, and retains the original profile identity", async () => {
  const { entry, search, compatible } = await load();
  const profile = {
    id: "a",
    name: "Dev",
    engine: "MySQL",
    host: "local",
    user: "alpha",
    port: 3306,
    database: "store",
    scope: "orders",
    password: "unused",
    tables: [],
  };
  const first = entry(1, profile, a, "SELECT * FROM invoices");
  const second = {
    ...entry(2, { ...profile, id: "b" }, b, "DROP TABLE other"),
    status: "Failed",
  };
  assert.equal(JSON.stringify(first).includes("unused"), false);
  assert.ok(compatible(first, profile));
  for (const key of ["id", "host", "user", "database", "port", "engine"])
    assert.ok(!compatible(first, { ...profile, [key]: "different" }));
  assert.ok(!compatible(first, null));
  for (const needle of ["DEV", "invoices", "orders", "alpha"])
    assert.deepEqual(search([first, second], needle, "a", "all"), [first]);
  assert.deepEqual(search([first, second], "", "all", "Failed"), [second]);
  assert.deepEqual(search([first, second], "", "all", "Pinned"), []);
});
test("history completes by run id, respects clear and bounds memory", async () => {
  const { append, finish } = await load();
  const h = Array.from({ length: 140 }, (_, id) => id).reduce(
    (h, id) => append(h, { id, sql: "select 1", pinned: id === 0 }),
    [],
  );
  assert.equal(h.length, 100);
  assert.ok(h.some((x) => x.id === 0));
  assert.equal(finish(h, 138, { status: "Failed" })[1].status, "Failed");
  assert.equal(h[1].status, undefined);
  assert.deepEqual(finish([], 139, { status: "Complete" }), []);
});
test("history filters use the newest recorded name after a profile rename", async () => {
  const { historySources } = await load();
  assert.deepEqual(
    historySources([
      { db: "a", name: "New" },
      { db: "b", name: "B" },
      { db: "a", name: "Old" },
    ]),
    [
      ["a", "New"],
      ["b", "B"],
    ],
  );
});
