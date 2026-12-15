const { test } = require("node:test");
const assert = require("node:assert/strict");
const tables = [
  ["customers", "table"],
  ["orders", "table"],
  ["active_customers", "view"],
];
const load = () => import("../ui/origin.mjs");

test("the built-in example and single-table selects map to their table", async () => {
  const { candidate } = await load();
  const sql = `select
  id, name, email, city,
  status, orders, joined_at
from customers
where joined_at >= '2024-01-01'
order by id
limit 100;`;
  const grid = {
    columns: ["id", "name", "email", "city", "status", "orders", "joined_at"],
  };
  for (const engine of ["SQLite", "PostgreSQL", "MySQL"]) {
    for (const statement of [
      sql,
      " SELECT * FROM customers;  ",
      "select * from customers where name = 'O''Hara' and id > 0 order by email desc, id asc limit 10 offset 2",
      "select * from customers where email is not null",
    ])
      assert.equal(
        candidate(statement, engine, grid, tables),
        "customers",
        statement,
      );
    assert.equal(
      candidate(
        "select id, name from customers",
        engine,
        { columns: ["id", "name"] },
        tables,
      ),
      "customers",
    );
  }
});

test("comments, scripts, expressions, aliases and multi-source results stay read-only", async () => {
  const { candidate } = await load();
  for (const sql of [
    "select id as name from customers",
    "select name id from customers",
    "select id from customers c",
    "select * from main.customers",
    "select * from customers, orders",
    "select * from customers join orders on 1=1",
    "select * from customers union select * from orders",
    "select * from (select * from customers)",
    "select * from customers where id in (select id from orders)",
    "select * from customers where exists(select 1)",
    "select * from customers order by random()",
    "select * from customers group by id",
    "select * from customers for update",
    "select distinct id from customers",
    "select id + 1 from customers",
    "select current_timestamp from customers",
    "select id, id from customers",
    "delete from customers returning id",
    "with t as (select * from customers) select * from t",
    "select * from customers; select * from orders",
    "select * from customers;;",
    "select * from customers -- trailing",
    "select * from customers /*! union select * from orders */",
    "select * from customers # note",
    "select * from customers where id='unterminated",
    "select * from customers where name='a\\'; select * from orders; --'",
    "select * from customers where",
    "select * from customers limit 10 trailing",
    "select * from customers\0;select 1",
    "select * from active_customers",
    "select * from unknown",
  ])
    assert.equal(
      candidate(sql, "SQLite", { columns: ["id"] }, tables),
      null,
      sql,
    );
  assert.equal(
    candidate(
      "select current_timestamp from customers",
      "SQLite",
      { columns: ["current_timestamp"] },
      tables,
    ),
    null,
  );
});

test("metadata and result column labels must agree", async () => {
  const { candidate } = await load();
  const star = "select * from customers";
  for (const columns of [[], [""], ["id", "ID"], ["id", null]]) {
    assert.equal(candidate(star, "SQLite", { columns }, tables), null);
  }
  const grid = { columns: ["id", "name"] };
  assert.equal(
    candidate("select name,id from customers", "SQLite", grid, tables),
    null,
  );
  assert.equal(
    candidate(star, "SQLite", grid, [...tables, ["Customers", "table"]]),
    null,
  );
  assert.equal(candidate(star, "other", grid, tables), null);
  assert.equal(candidate(star, "SQLite", grid, undefined), null);
  assert.equal(
    candidate("select * from Customers", "PostgreSQL", grid, tables),
    "customers",
  );
  assert.equal(
    candidate("select * from Customers", "MySQL", grid, tables),
    null,
  );
  assert.equal(
    candidate("select * from Customers", "SQLite", grid, tables),
    "customers",
  );
  assert.equal(
    candidate("select * from customers", "PostgreSQL", grid, [
      ["Customers", "table"],
    ]),
    null,
  );
});

test("preflight skips only result-dependent checks", async () => {
  const { candidate } = await load();
  assert.equal(
    candidate("select id,name from customers", "SQLite", null, tables),
    "customers",
  );
  assert.equal(
    candidate("select id,id from customers", "SQLite", null, tables),
    null,
  );
  assert.equal(
    candidate("select * from active_customers", "SQLite", null, tables),
    null,
  );
  assert.equal(
    candidate(
      "select * from customers; select * from orders",
      "SQLite",
      null,
      tables,
    ),
    null,
  );
  assert.equal(
    candidate("select * from customers", "SQLite", {}, tables),
    null,
  );
});

test("SQLite Unicode lookalikes cannot match an ASCII table name", async () => {
  const { candidate } = await load();
  assert.equal(
    candidate("select * from keys", "SQLite", null, [["Keys", "table"]]),
    null,
  );
});
