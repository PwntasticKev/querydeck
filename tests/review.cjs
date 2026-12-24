const { test } = require("node:test");
const assert = require("node:assert/strict");
const load = () => import("../ui/manual.mjs");

test("ordinary single reads run in one step", async () => {
  const { reviewReason } = await load();
  for (const sql of [
    "select 1",
    " SeLeCt * FROM names;\n",
    "select count(*) from invoices",
    "select c.name from customers c where id in (4,5)",
    "select a, b from t where name = 'Al''s'",
  ]) {
    assert.equal(reviewReason(sql), null, sql);
  }
});
test("review explains consequences even for ambiguous and indirect writes", async () => {
  const { reviewReason } = await load();
  for (const [sql, kind] of [
    ["delete from customers", /every row/i],
    ["update t set a=1 where b=2", /row/i],
    ["truncate table t", /remove/i],
    ["alter table t drop column c", /schema/i],
    ["select x into backup from t", /write/i],
    ["select a into outfile 'file' from t", /write/i],
    ["select 1; drop table t;", /statement/i],
    ["select 1; -- ignored\nupdate t set a=1", /statement/i],
    ["select 1 /*! INTO OUTFILE 'x' */", /comment/i],
    ["WITH q AS (DELETE FROM t RETURNING *) SELECT * FROM q", /change/i],
    ["select nextval('seq')", /function/i],
    ['select "customFn"()', /function/i],
    ["select * from t for update", /lock/i],
    ["begin", /transaction/i],
    ["commit", /transaction/i],
    ["rollback", /transaction/i],
    ["???", /change/i],
  ]) {
    assert.match(reviewReason(sql), kind, sql);
  }
});
test("qualified calls still prompt and long unbroken strings remain responsive", async () => {
  const { reviewReason } = await load();
  assert.match(reviewReason("select reports.count(id) from t"), /function/i);
  assert.match(reviewReason("select résumé()"), /function/i);
  assert.equal(reviewReason("select '" + "a".repeat(25000) + "'"), null);
});
test("only schema and scope changes reload the sidebar catalog", async () => {
  const { changesSchema } = await load();
  for (const sql of [
    "create table t(id int)",
    "  DROP VIEW v;",
    "alter table t add c int",
    "insert into t values (1);\ncreate index i on t(c)",
    "/* setup */ create table t(id int)",
    "-- note\ntruncate t",
    "use reporting",
    "set search_path to billing",
    "rollback",
    "attach database 'x.db' as x",
  ])
    assert.equal(changesSchema(sql), true, sql);
  for (const sql of [
    "select 1",
    "select date('now'), json_extract(x, '$.a') from t",
    "select count(*) from orders -- drop table orders",
    "update t set c = 1 where id = 2",
    "insert into t select * from created_items",
    "select * from t where note = 'x' /* ; drop table t */",
  ])
    assert.equal(changesSchema(sql), false, sql);
});
