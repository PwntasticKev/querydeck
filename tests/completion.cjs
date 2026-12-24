const { test } = require("node:test");
const assert = require("node:assert/strict");

const shop = {
  customers: [
    ["id", "INTEGER", "1"],
    ["name", "TEXT", "0"],
    ["Email", "TEXT", "0"],
    ["order", "TEXT", "0"],
  ],
  orders: [
    ["id", "INTEGER", "1"],
    ["customer_id", "INTEGER", "0"],
    ["total", "NUMERIC", "0"],
  ],
  "Line Items": [
    ["order_id", "INTEGER", "1"],
    ["sku", "TEXT", "1"],
  ],
};
const sqliteKeys = {
  orders: [
    ["foreign key 1", "foreign key", "(customer_id) references customers"],
  ],
  "Line Items": [
    ["primary key", "primary key", "(order_id, sku)"],
    [
      "foreign key 1",
      "foreign key",
      "(order_id) references orders (id) on delete cascade",
    ],
  ],
};

async function setup(engine = "SQLite", options = {}) {
  const { completionSources } = await import("../ui/completionSource.mjs");
  const { EditorState } = await import("@codemirror/state");
  const { CompletionContext } = await import("@codemirror/autocomplete");
  const dialect = (await import("@codemirror/lang-sql"))[engine];
  const catalog = options.catalog ?? shop;
  const requests = [];
  const sources = completionSources({
    dialect,
    engine,
    tables: Object.keys(catalog).map((name) => [
      name,
      options.views?.includes(name) ? "view" : "table",
    ]),
    canReadKeys: options.canReadKeys,
    request: async (op, args) => {
      requests.push(args ? op + " " + args.table : op);
      if (options.request) return options.request(op, args);
      if (op === "columns") return { rows: catalog[args.table] };
      if (op === "schemas") return { current: options.schema, names: [] };
      return (
        options.details?.[args.table] ?? {
          constraints: sqliteKeys[args.table] ?? [],
        }
      );
    },
  });
  async function run(text, explicit = false) {
    const pos = text.indexOf("|");
    const state = EditorState.create({
      doc: text.replace("|", ""),
      extensions: [dialect.extension],
    });
    const found = {};
    for (const name of ["words", "columns", "joins"]) {
      const reply = await sources[name](
        new CompletionContext(state, pos, explicit),
      );
      found[name] = reply?.options ?? [];
      found[name + "Result"] = reply;
    }
    return found;
  }
  const inserted = (o) =>
    typeof o.apply === "string" ? o.apply : (o.displayLabel ?? o.label);
  // What each column suggestion would insert, best first.
  const columns = async (text, explicit) =>
    (await run(text, explicit)).columns
      .toSorted((a, b) => b.boost - a.boost)
      .map(inserted);
  const words = async (text, type, explicit) =>
    (await run(text, explicit)).words
      .filter((o) => !type || o.type === type)
      .map(inserted);
  const joins = async (text) => (await run(text)).joins.map((o) => o.label);
  return { run, columns, words, joins, requests, sources };
}
const all = ["id", "name", "Email", '"order"'];

test("columns come from the statement's tables, before or after the cursor", async () => {
  const { columns, run, requests } = await setup();
  for (const sql of [
    "select n| from customers",
    "select id from customers where n|",
    "select id, n| from customers where id = 1",
    "select id from customers order by n|",
    "select count(n|) from customers",
    "select upper(name), n|\nfrom customers;",
    "update customers set name = n|",
    "delete from customers where n|",
    "select 1; select n| from customers; select * from orders",
    "select * from orders;\n\nselect n| from customers",
    "select x from orders union select n| from customers",
    "explain select n| from main.customers",
    'select n| from "customers"',
    "select n| from [customers]",
    "select a -- from orders\n, n| from customers",
    "select ';', n| from customers",
    "with t as (select 1) select n| from customers",
  ])
    assert.deepEqual((await columns(sql)).toSorted(), all.toSorted(), sql);
  assert.deepEqual(new Set(requests), new Set(["columns customers"]));
  const [first] = (await run("select n| from customers")).columns;
  assert.equal(first.detail, "customers · integer");
});

test("names are qualified only when two tables share them", async () => {
  const { columns, run } = await setup();
  const joined = await columns(
    "select i| from customers c join orders o on c.id = o.customer_id",
  );
  assert.deepEqual(
    joined.toSorted(),
    [
      '"order"',
      "Email",
      "c.id",
      "customer_id",
      "name",
      "o.id",
      "total",
    ].toSorted(),
  );
  const { columns: found } = await run("select i| from customers, orders");
  const shown = found.find((o) => o.displayLabel === "orders.id");
  assert.equal(shown.label, "id");
  assert.equal(shown.apply, "orders.id");
  // A column merged by USING is one column.
  assert.deepEqual(
    (await columns("select i| from customers join orders using (id)")).filter(
      (name) => /\bid$/.test(name) && !/_/.test(name),
    ),
    ["id"],
  );
  assert.ok(
    (await columns("select i| from customers natural join orders")).includes(
      "id",
    ),
  );
});

test("aliases, subqueries and CTEs resolve to their own columns", async () => {
  const { columns } = await setup();
  for (const [sql, want] of [
    ["select c.| from customers c", all],
    ["select c.n| from customers as c", all],
    ["select C.| from customers c", all],
    ["select customers.| from customers c", []],
    ["select customers.|", all],
    ["select customers.| from orders", []],
    ["select main.orders.| from main.orders", ["id", "customer_id", "total"]],
    [
      "select x.| from (select id, total as amount from orders) x",
      ["id", "amount"],
    ],
    [
      "select a| from (select id, total amount, count(*) from orders) x",
      ["id", "amount"],
    ],
    [
      "select x.| from (select * from orders) x",
      ["id", "customer_id", "total"],
    ],
    [
      "with t as (select id, total from orders) select t| from t",
      ["id", "total"],
    ],
    [
      "with t(a, b) as (select id, total from orders) select a| from t",
      ["a", "b"],
    ],
    [
      "with a as (select id from orders), b as (select a.id as z from a) select z| from b",
      ["z"],
    ],
    [
      "with orders as (select id as only_id from customers) select o| from orders",
      ["only_id"],
    ],
    [
      "with orders as (select * from orders) select o| from orders",
      ["id", "customer_id", "total"],
    ],
    [
      "with t as (select t| from orders) select 1 from customers",
      ["id", "customer_id", "total"],
    ],
    [
      "with recursive t as (select id from orders union all select i| from t) select 1",
      ["id"],
    ],
    ["select * from (select t| from orders", ["id", "customer_id", "total"]],
    ["select * from (values (1)) v where v.|", []],
    ["select g.| from generate_series(1, 2) g", []],
    ["select missing.| from customers", []],
    ["select n| from missing", []],
    ["select a.b.c.| from orders", []],
  ])
    assert.deepEqual((await columns(sql)).toSorted(), want.toSorted(), sql);
});

test("a subquery sees outer tables after its own", async () => {
  const { columns } = await setup();
  const found = await columns(
    "select * from customers where exists (select 1 from orders where i|)",
  );
  assert.equal(found[0], "id");
  assert.ok(
    found.includes("customers.id"),
    "shadowed outer names are qualified",
  );
  assert.ok(found.indexOf("total") < found.indexOf("name"));
  // A derived table cannot see its siblings.
  const derived = await columns(
    "select * from customers c, (select t| from orders) o",
  );
  assert.ok(!derived.includes("name"));
  assert.deepEqual(
    (
      await columns(
        "select * from customers c where id in (select c.| from orders)",
      )
    ).length,
    4,
  );
});

test("targets are offered where only that table's columns fit", async () => {
  const { columns, words } = await setup();
  const own = ["id", "customer_id", "total"];
  for (const sql of [
    "insert into orders (|",
    "insert into orders (id, t|) values (1, 2)",
    "update orders set t|",
    "update orders set id = 1, t|",
    "insert into orders values (1) on conflict (i|) do nothing",
    "create index i on orders (t|)",
    "alter table orders drop column t|",
  ]) {
    assert.deepEqual(await columns(sql, true), own, sql);
    assert.deepEqual(await words(sql), [], sql);
  }
  assert.deepEqual(await columns("insert into orders values (t|)"), []);
  assert.deepEqual(
    await columns("select * from customers join orders using (i|)"),
    ["id"],
  );
  assert.deepEqual(
    await columns(
      'select * from customers join orders using (i|) join "Line Items" l on true',
    ),
    ["id"],
  );
  assert.deepEqual(
    await columns("insert into orders (id) values (1) returning t|"),
    own,
  );
  assert.ok(
    (
      await columns(
        "insert into orders values (1) on conflict (id) do update set id = e|",
      )
    ).includes("excluded.total"),
  );
});

test("output names can be used in ORDER BY", async () => {
  const { columns } = await setup();
  const sql = "select name, count(*) as visits from customers group by name";
  assert.equal((await columns(sql + " order by v|"))[0], "visits");
  assert.ok(!(await columns(sql + " having v|")).includes("visits"));
  assert.deepEqual(
    await columns(
      "select id as key from orders union select id from customers order by k|",
    ),
    ["key"],
  );
});

test("tables follow FROM and JOIN, and nothing else does", async () => {
  const { words, columns } = await setup();
  const tables = ["customers", "orders", '"Line Items"'];
  for (const sql of [
    "select * from o|",
    "select * from customers join o|",
    "select * from customers c left join o| on true",
    "select * from customers, o|",
    "insert into o|",
    "update o|",
    "delete from o|",
    "drop table o|",
    "drop table if exists o|",
    "alter table o|",
    "select * from customers where id in (select id from o|",
  ]) {
    assert.deepEqual(await words(sql), tables, sql);
    assert.deepEqual(await columns(sql), [], sql);
  }
  assert.equal(
    (await words("with recent as (select 1) select * from r|"))[0],
    "recent",
  );
  assert.deepEqual(await columns("select * from main.|"), tables);
  assert.deepEqual(await columns("select * from other.|"), []);
});

test("nothing is offered in text, comments, numbers and new names", async () => {
  const { run } = await setup();
  for (const sql of [
    "select 'na|' from customers",
    "select 'na| from customers",
    "select 1 -- na|",
    "select 1 -- na|\nfrom customers",
    "select /* na| */ 1 from customers",
    "select /* na| from customers",
    "select 1| from customers",
    "select id as n| from customers",
    "select * from customers as n|",
    "select * from customers n|",
    "select * from customers limit n|",
    "create table n|",
    "with n|",
    'select "name"| from customers',
  ]) {
    const { words, columns, joins } = await run(sql);
    assert.deepEqual([...words, ...columns, ...joins], [], sql);
  }
  const quiet = await run("select | from customers");
  assert.deepEqual([...quiet.words, ...quiet.columns], []);
  assert.ok((await run("select | from customers", true)).columns.length);
});

test("keywords fit their place and follow the statement's case", async () => {
  const { words, columns } = await setup();
  const after = await words("select * from customers wh|", "keyword");
  assert.ok(after.includes("where") && after.includes("left join"));
  assert.deepEqual(await columns("select * from customers wh|"), []);
  assert.deepEqual(await columns("select id fr| from customers"), []);
  assert.ok((await words("SELECT * FROM customers wh|")).includes("WHERE"));
  assert.ok((await words("select CO|")).includes("COUNT"));
  assert.ok((await words("sel|")).includes("select"));
  assert.ok((await words("select 1; upd|")).includes("update"));
  assert.ok((await words("create table t (id in|")).includes("integer"));
  assert.ok(!(await words("select na| from customers")).includes("vacuum"));
  assert.ok(
    (await words("select | from customers", null, true)).includes("vacuum"),
  );
});

test("ranking puts columns over functions and keywords", async () => {
  const { run } = await setup();
  const { words, columns } = await run("select e| from customers");
  // `Email` still wins although its case differs from the typed letter.
  const email = columns.find((o) => o.label === "Email").boost - 200;
  assert.ok(words.every((o) => o.boost < email));
});

test("each engine folds and quotes names its own way", async () => {
  const catalog = {
    Users: [
      ["userId", "int", "1"],
      ["name", "text", "0"],
      ["rank", "int", "0"],
    ],
    users: [["email", "text", "1"]],
  };
  const pg = await setup("PostgreSQL", { catalog, schema: "public" });
  assert.deepEqual(await pg.columns("select u| from Users"), ["email"]);
  assert.deepEqual(await pg.columns('select u| from "Users"'), [
    '"userId"',
    "name",
    "rank",
  ]);
  assert.deepEqual(await pg.columns("select e| from public.users"), ["email"]);
  assert.deepEqual(await pg.columns("select e| from other.users"), []);
  assert.deepEqual(await pg.columns("select * from public.|"), [
    '"Users"',
    "users",
  ]);
  assert.deepEqual(await pg.words("select x::te|", "function"), []);
  assert.ok((await pg.words("select x::te|")).includes("text"));
  assert.ok((await pg.words("select st| from users")).includes("string_agg"));
  const { Users } = catalog;
  const my = await setup("MySQL", { catalog: { Users }, schema: "shop" });
  assert.deepEqual(await my.columns("select n| from users"), [
    "userId",
    "name",
    "`rank`",
  ]);
  assert.deepEqual(await my.columns("select `u|` from Users"), [
    "userId`",
    "name`",
    "rank`",
  ]);
  assert.deepEqual(await my.columns('select "u|" from Users'), []);
  assert.deepEqual(
    await my.columns("insert into Users values (1) on duplicate key update n|"),
    ["userId", "name", "`rank`"],
  );
});

test("names finish inside quotes, including the closing quote", async () => {
  const { run } = await setup();
  const { wordsResult } = await run('select * from "Li|"');
  assert.equal(wordsResult.from, 15);
  assert.equal(wordsResult.to, 18);
  assert.ok(wordsResult.options.some((o) => o.apply === 'Line Items"'));
});

test("JOIN ... ON offers foreign keys in both directions", async () => {
  const { joins, requests } = await setup();
  assert.deepEqual(
    await joins("select * from customers c join orders o on |"),
    ["o.customer_id = c.id"],
  );
  assert.deepEqual(await joins("select * from orders join customers on |"), [
    "customers.id = orders.customer_id",
  ]);
  assert.deepEqual(
    await joins(
      'select * from customers c join orders o on o.customer_id = c.id join "Line Items" i on i.| where 1',
    ),
    ["i.order_id = o.id"],
  );
  const before = requests.length;
  for (const sql of [
    "select * from customers c join orders o on|",
    "select * from customers c join orders o on o.id = |",
    "select * from customers where |",
    "select * from customers join customers on |",
    "with orders as (select 1) select * from customers c join orders o on |",
  ])
    assert.deepEqual(await joins(sql), [], sql);
  assert.deepEqual(
    requests.slice(before),
    ["details customers"].filter((r) => !requests.slice(0, before).includes(r)),
  );
});

test("foreign keys are read from each engine's own text", async () => {
  const { foreignKeys } = await import("../ui/completion.mjs");
  const pg = (definition) =>
    foreignKeys(
      { constraints: [["fk", "foreign key", definition]] },
      "PostgreSQL",
    );
  assert.deepEqual(
    pg(
      'FOREIGN KEY (a, "B ""c") REFERENCES "Other T"(x, "Y,z") ON DELETE CASCADE',
    ),
    [{ columns: ["a", 'B "c'], table: "Other T", references: ["x", "Y,z"] }],
  );
  assert.deepEqual(pg("FOREIGN KEY (a) REFERENCES billing.t(id)"), []);
  const ddl = [
    "CREATE TABLE `t` (",
    "  `a` int COMMENT 'CONSTRAINT x FOREIGN KEY (`a`) REFERENCES `no` (`id`)',",
    "  CONSTRAINT `one` FOREIGN KEY (`a`, `b c`) REFERENCES `p``q` (`x`, `y`) ON DELETE CASCADE,",
    "  CONSTRAINT `two` FOREIGN KEY (`a`) REFERENCES `other`.`p` (`x`)",
    ");",
  ].join("\n");
  assert.deepEqual(foreignKeys({ ddl }, "MySQL"), [
    { columns: ["a", "b c"], table: "p`q", references: ["x", "y"] },
  ]);
  assert.deepEqual(foreignKeys({ ddl: null }, "MySQL"), []);
  assert.deepEqual(foreignKeys(null, "SQLite"), []);
});

test("composite and unverifiable foreign keys", async () => {
  const catalog = {
    parent: [
      ["x", "int", "1"],
      ["y", "int", "1"],
    ],
    child: [
      ["a", "int", "0"],
      ["b", "int", "0"],
    ],
  };
  const details = (definition) => ({
    child: { constraints: [["fk", "foreign key", definition]] },
  });
  const sql = "select * from parent p join child c on |";
  const good = await setup("SQLite", {
    catalog,
    details: details("(a, b) references parent (x, y)"),
  });
  assert.deepEqual(await good.joins(sql), ["c.a = p.x and c.b = p.y"]);
  for (const definition of [
    "(a, b) references parent",
    "(a) references parent (gone)",
    "(a) references elsewhere (x)",
  ]) {
    const { joins } = await setup("SQLite", {
      catalog,
      details: details(definition),
    });
    assert.deepEqual(await joins(sql), [], definition);
  }
  const view = await setup("SQLite", { catalog, views: ["child"] });
  assert.deepEqual(await view.joins(sql), []);
  assert.ok(!view.requests.includes("details child"));
});

test("requests are lazy, deduplicated, cached and one at a time", async () => {
  let active = 0;
  let most = 0;
  const catalog = Object.fromEntries(
    Array.from({ length: 1000 }, (_, i) => ["t" + i, [["c" + i, "int", "0"]]]),
  );
  const { columns, words, requests } = await setup("SQLite", {
    catalog,
    request: async (op, { table }) => {
      most = Math.max(most, ++active);
      await new Promise((done) => setTimeout(done, 1));
      active--;
      return { rows: catalog[table] };
    },
  });
  assert.equal((await words("select * from t|")).length, 1000);
  assert.deepEqual(requests, []);
  const sql = "select c| from t1, t2, t3 join t4 on true";
  const [a, b] = await Promise.all([columns(sql), columns(sql)]);
  assert.deepEqual(a, b);
  assert.equal(a.length, 4);
  await columns(sql);
  assert.deepEqual(requests.toSorted(), [
    "columns t1",
    "columns t2",
    "columns t3",
    "columns t4",
  ]);
  assert.equal(most, 1);
});

test("a failed load is not repeated on every keystroke", async () => {
  const { metadataQueue } = await import("../ui/metadata.mjs");
  const warn = console.warn;
  console.warn = () => {};
  try {
    let time = 0;
    let calls = 0;
    const queue = metadataQueue(
      async () => {
        if (++calls === 1) throw new Error("aborted transaction");
        return "ok";
      },
      { now: () => time, retry: 100 },
    );
    assert.equal(await queue.load("columns", { table: "a" }), undefined);
    assert.equal(queue.peek("columns", { table: "a" }), null);
    await queue.load("columns", { table: "a" });
    assert.equal(calls, 1);
    time = 100;
    assert.equal(await queue.load("columns", { table: "a" }), "ok");
    assert.equal(queue.peek("columns", { table: "a" }), "ok");
  } finally {
    console.warn = warn;
  }
});

test("the newest request goes first and old ones are given up", async () => {
  const { metadataQueue } = await import("../ui/metadata.mjs");
  const order = [];
  let release;
  const queue = metadataQueue(
    (op) => {
      order.push(op);
      return op === "a" ? new Promise((done) => (release = done)) : op;
    },
    { limit: 2 },
  );
  const replies = ["a", "b", "c", "d", "c"].map((op) => queue.load(op));
  release("a");
  assert.deepEqual(await Promise.all(replies), ["a", undefined, "c", "d", "c"]);
  assert.deepEqual(order, ["a", "c", "d"]);
});

test("foreign keys wait until reading them is safe", async () => {
  const { sources, requests } = await setup("PostgreSQL", {
    canReadKeys: () => false,
  });
  const { EditorState } = await import("@codemirror/state");
  const { CompletionContext } = await import("@codemirror/autocomplete");
  const { PostgreSQL } = await import("@codemirror/lang-sql");
  const doc = "select * from customers c join orders o on ";
  const state = EditorState.create({ doc, extensions: [PostgreSQL.extension] });
  const context = new CompletionContext(state, doc.length, false, {});
  assert.equal(await sources.joins(context), null);
  assert.deepEqual(requests, []);
});

test("an abandoned request offers nothing", async () => {
  const { sources } = await setup();
  const { EditorState } = await import("@codemirror/state");
  const { CompletionContext } = await import("@codemirror/autocomplete");
  const { SQLite } = await import("@codemirror/lang-sql");
  const state = EditorState.create({
    doc: "select customers.",
    extensions: [SQLite.extension],
  });
  const context = new CompletionContext(state, 17, false);
  const expired = Object.create(context, { aborted: { value: true } });
  assert.equal(await sources.columns(expired), null);
});

test("long scripts and statements stay responsive", async () => {
  const { words, columns } = await setup();
  const script = "select id, name from customers where id = 1;\n".repeat(2000);
  const start = performance.now();
  // Parsing continues across calls, as it does while the user types.
  await columns(script + "select n| from customers");
  assert.ok(performance.now() - start < 1000);
  assert.deepEqual(
    await words(
      "insert into orders values " + "(1, 2, 3), ".repeat(9000) + "(c|",
    ),
    [],
  );
});

test("unfinished SQL never throws", async () => {
  const { run } = await setup();
  const sql =
    "with a (x) as (select o.id, count(*) c from orders o left join customers c on o.customer_id = c.id group by 1), b as not materialized (select * from a) insert into main.orders as t (id, total) select x, sum(c) over (partition by x order by c desc) from b, lateral (select 1) z where x is not distinct from 2 on conflict (id) do update set total = excluded.total returning id;";
  for (let i = 0; i <= sql.length; i += 1) {
    await run(sql.slice(0, i) + "|", true);
    if (i % 3 === 0) await run(sql.slice(0, i) + "|" + sql.slice(i), true);
    if (i % 7 === 0) await run("|" + sql.slice(i), true);
  }
});

test("lookups stop as soon as the session is gone", async () => {
  const { metadataQueue } = await import("../ui/metadata.mjs");
  const warn = console.warn;
  console.warn = () => {};
  try {
    for (const gone of [{ lost: { sent: true } }, { retired: true }]) {
      const asked = [];
      let fail;
      const queue = metadataQueue((op) => {
        asked.push(op);
        return new Promise((_, reject) => (fail = reject));
      });
      const replies = ["a", "b", "c"].map((op) => queue.load(op));
      fail(Object.assign(new Error("gone"), gone));
      assert.deepEqual(await Promise.all(replies), Array(3).fill(undefined));
      assert.deepEqual(asked, ["a"]);
      assert.equal(queue.peek("c"), null);
    }
  } finally {
    console.warn = warn;
  }
});
