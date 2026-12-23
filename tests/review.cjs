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
test("column suggestions use only the requested table, cache per source, and quote names", async () => {
  const { columnSource } = await load();
  const { EditorState } = await import("@codemirror/state");
  const { CompletionContext } = await import("@codemirror/autocomplete");
  const { SQLite } = await import("@codemirror/lang-sql");
  const requests = [];
  const loadColumns = async (name) => {
    requests.push(name);
    return [
      ["name", "text"],
      ['pair"label', "text"],
    ];
  };
  const source = columnSource(
    SQLite,
    [["customers"], ["unrelated"]],
    loadColumns,
  );
  async function complete(text) {
    const pos = text.indexOf("|");
    const state = EditorState.create({
      doc: text.replace("|", ""),
      extensions: [SQLite.extension],
    });
    return source(new CompletionContext(state, pos, false));
  }
  assert.equal(await complete("select missing.|"), null);
  assert.equal(await complete("select 'customers.|'"), null);
  assert.equal(await complete("select 1 -- customers.|"), null);
  assert.deepEqual(requests, []);
  const columns = await complete("select customers.|");
  assert.equal(columns.options[0].label, "name");
  assert.equal(columns.options[1].apply, '"pair""label"');
  assert.equal(
    (await complete("select c.n| from customers as c")).options[0].detail,
    "text",
  );
  assert.deepEqual(requests, ["customers"]);
});

test("qualified calls still prompt and long unbroken strings remain responsive", async () => {
  const { reviewReason } = await load();
  assert.match(reviewReason("select reports.count(id) from t"), /function/i);
  assert.match(reviewReason("select résumé()"), /function/i);
  assert.equal(reviewReason("select '" + "a".repeat(25000) + "'"), null);
});
test("completion respects server quoting and abandoned requests", async () => {
  const { columnSource } = await load();
  const { EditorState } = await import("@codemirror/state");
  const { CompletionContext } = await import("@codemirror/autocomplete");
  const { MySQL, PostgreSQL } = await import("@codemirror/lang-sql");
  for (const dialect of [MySQL, PostgreSQL]) {
    const doc = "select t. from notes t";
    const state = EditorState.create({ doc, extensions: [dialect.extension] });
    const ctx = new CompletionContext(state, 9, false);
    const quote = dialect === MySQL ? "`" : '"';
    const source = columnSource(dialect, [["notes"]], async () => [
      ["select", "text"],
      ["name" + quote, "text"],
    ]);
    const result = await source(ctx);
    assert.equal(result.options[0].apply, quote + "select" + quote);
    assert.equal(result.options[1].apply, quote + "name" + quote.repeat(3));
    const expired = Object.create(ctx, { aborted: { value: true } });
    assert.equal(await source(expired), null);
  }
});

test("a new editor rechecks columns even when it shares the catalog", async () => {
  const { columnSource } = await load();
  const { EditorState } = await import("@codemirror/state");
  const { CompletionContext } = await import("@codemirror/autocomplete");
  const { SQLite } = await import("@codemirror/lang-sql");
  const state = EditorState.create({
    doc: "select notes.",
    extensions: [SQLite.extension],
  });
  let column = "body";
  const source = columnSource(SQLite, [["notes"]], async () => [
    [column, "text"],
  ]);
  const complete = (view) =>
    source(new CompletionContext(state, state.doc.length, false, view));
  const first = {};
  assert.equal((await complete(first)).options[0].label, "body");
  column = "memo";
  assert.equal((await complete(first)).options[0].label, "body");
  assert.equal((await complete({})).options[0].label, "memo");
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
