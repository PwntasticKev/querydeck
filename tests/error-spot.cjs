const test = require("node:test");
const assert = require("node:assert/strict");
const load = () => import("../ui/errorSpot.mjs");

test("finds what SQLite, Postgres and MySQL errors point at", async () => {
  const { errorSpot } = await load();
  const sql = "select *\nfrm customers";
  assert.deepEqual(errorSpot('near "frm": syntax error', sql), {
    from: 9,
    to: 12,
    token: "frm",
  });
  assert.equal(errorSpot('syntax error at or near "frm"', sql).from, 9);
  assert.equal(
    errorSpot(
      "You have an error in your SQL syntax; check the manual near 'frm customers' at line 2",
      sql,
    ).from,
    9,
  );
  const missing = "select id from Orders o join nowhere n on n.id = o.id";
  assert.equal(errorSpot("no such table: nowhere", missing).token, "nowhere");
  assert.equal(
    errorSpot('relation "public.nowhere" does not exist', missing).token,
    "nowhere",
  );
  assert.equal(
    errorSpot("Table 'shop.nowhere' doesn't exist", missing).from,
    missing.indexOf("nowhere"),
  );
  assert.equal(
    errorSpot("Unknown column 'n.idx' in 'on clause'", "select n.idx from n")
      .from,
    7,
  );
});

test("matches whole words only and gives up when nothing matches", async () => {
  const { errorSpot } = await load();
  assert.equal(
    errorSpot("no such column: id", "select uid, id from t").from,
    12,
  );
  assert.equal(errorSpot("no such column: zzz", "select 1"), null);
  assert.equal(errorSpot("database is locked", "select 1"), null);
  assert.equal(errorSpot(null, "select 1"), null);
});
