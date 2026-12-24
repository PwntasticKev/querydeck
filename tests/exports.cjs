const { test } = require("node:test");
const assert = require("node:assert/strict");
const load = () => import("../ui/exports.mjs");

test("only a plain SELECT can run again for a full export", async () => {
  const { repeatable } = await load();
  for (const sql of [
    "select * from orders",
    " SELECT count(*) FROM orders where id > 5;\n",
  ])
    assert.equal(repeatable(sql), true, sql);
  for (const sql of [
    undefined,
    "",
    "delete from orders",
    "insert into t values (1) returning id",
    "with x as (delete from t returning *) select * from x",
    "select 1; delete from orders",
    "select nextval('seq')",
    "select * into backup from orders",
    "select * from orders for update",
    "select 1 /*! into outfile 'x' */",
    "select 1 -- note",
    "select 1\0",
    "explain select 1",
  ])
    assert.equal(repeatable(sql), false, String(sql));
});

test("every state of an export reads clearly", async () => {
  const { exportStatus } = await load();
  const job = { name: "orders", format: "ndjson", rows: 0, state: "running" };
  assert.equal(exportStatus(job), "Exporting orders to NDJSON…");
  assert.match(exportStatus({ ...job, rows: 1 }), /· 1 row written$/);
  assert.match(
    exportStatus({ ...job, rows: 12345 }),
    /· 12.?345 rows written$/,
  );
  assert.match(
    exportStatus({ ...job, state: "done" }),
    /^Exported 0 rows of orders to NDJSON$/,
  );
  assert.match(
    exportStatus({ ...job, state: "cancelled" }),
    /No file was changed/,
  );
  assert.match(
    exportStatus({ ...job, state: "failed", error: "Disk full." }),
    /Disk full\.$/,
  );
});

test("quitting warns about a running export", async () => {
  const { quitWarning } = await import("../ui/transaction.mjs");
  assert.equal(quitWarning([], [], 0), null);
  assert.match(quitWarning([], [], 1), /An export is .*discarded/);
  assert.match(quitWarning([], [{ busy: true }], 2), /2 exports are/);
});

test("repeated headings never overwrite a key", async () => {
  const { uniqueKeys } = await import("../ui/copyFormats.mjs");
  assert.deepEqual(uniqueKeys(["a", "a", "a_2", "a"]), [
    "a",
    "a_3",
    "a_2",
    "a_4",
  ]);
});
