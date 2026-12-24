const { test } = require("node:test");
const assert = require("node:assert/strict");
const load = () => import("../ui/danger.mjs");
const engines = ["SQLite", "PostgreSQL", "MySQL"];

test("statements that can empty or remove a table are named", async () => {
  const { dangers } = await load();
  for (const [sql, ...expected] of [
    ["delete from orders", "DELETE without WHERE"],
    ["UPDATE orders SET total = 0;", "UPDATE without WHERE"],
    ["drop table orders", "DROP TABLE"],
    ["drop view if exists v", "DROP VIEW"],
    ["truncate orders", "TRUNCATE"],
    ["alter table orders drop column total", "ALTER with DROP"],
    [
      "select 1; delete from a; drop table b",
      "DELETE without WHERE",
      "DROP TABLE",
    ],
    ["delete from orders -- where id = 1", "DELETE without WHERE"],
    ["delete from orders /* where id = 1 */", "DELETE without WHERE"],
    ["update t set note = 'where'", "UPDATE without WHERE"],
    // The WHERE belongs to a subquery, not to the statement.
    [
      "update t set a = (select b from c where c.id = 1)",
      "UPDATE without WHERE",
    ],
    ["with q as (select 1 where 1 = 1) delete from t", "DELETE without WHERE"],
    [
      "with d as (delete from t returning id) select * from d where id > 1",
      "DELETE without WHERE",
    ],
    ["explain analyze delete from t", "DELETE without WHERE"],
  ])
    for (const engine of engines)
      assert.deepEqual(dangers(sql, engine), expected, engine + " " + sql);
});

test("ordinary work is not named", async () => {
  const { dangers } = await load();
  for (const sql of [
    "",
    "select * from orders",
    "select 'drop table t; delete from t'",
    'select "delete" from t',
    "delete from orders where id = 1",
    "update orders set total = 0 where id in (select id from x)",
    "insert into t values (1) on conflict (id) do update set a = 1",
    "insert into t values (1) on duplicate key update a = 1",
    "select * from t for update",
    "create table t (id int references a on delete cascade on update cascade)",
    "alter table t add column dropped int",
    "with d as (delete from t where id = 1 returning id) select * from d",
    "merge into t using s on t.id = s.id when matched then delete",
  ])
    for (const engine of engines)
      assert.deepEqual(dangers(sql, engine), [], engine + " " + sql);
});

test("each engine's quoting is followed", async () => {
  const { dangers } = await load();
  const hidden = ["DELETE without WHERE"];
  assert.deepEqual(dangers("/*! delete from t */", "MySQL"), hidden);
  assert.deepEqual(dangers("select 'a\\'; delete from t; -- '", "MySQL"), []);
  assert.deepEqual(
    dangers("select 'a\\'; delete from t; -- '", "PostgreSQL"),
    hidden,
  );
  assert.deepEqual(
    dangers("select E'a\\'; delete from t; -- '", "PostgreSQL"),
    [],
  );
  assert.deepEqual(
    dangers("do $$ begin delete from t; end $$", "PostgreSQL"),
    hidden,
  );
  assert.deepEqual(
    dangers(
      "create function f() returns void as $a$ delete from t $a$ language sql",
      "PostgreSQL",
    ),
    [],
  );
  assert.deepEqual(dangers("select $1; delete from t", "PostgreSQL"), hidden);
});

test("unfinished and long text ends quickly", async () => {
  const { dangers } = await load();
  for (const engine of engines)
    for (const sql of ["'", "/*", "$$", "$a$", "`", "e'\\", "(((", ")))"])
      dangers(sql, engine);
  const started = performance.now();
  dangers(
    "insert into t values ('" + "x$y ".repeat(200_000) + "');",
    "PostgreSQL",
  );
  dangers("select $1, ".repeat(50_000), "PostgreSQL");
  assert.ok(performance.now() - started < 2000);
});
