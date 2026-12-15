const { test } = require("node:test");
const assert = require("node:assert/strict");
const load = () => import("../ui/outline.mjs");

test("outline follows top-level clauses and preserves exact offsets", async () => {
  const { outline, currentStatement } = await load();
  const sql =
    "-- reports\nselect '東京;x', id\nfrom users\nleft join (select id from a) x on x.id=users.id\nwhere active=1 order by id;\nupdate users set active=0 where id=1;";
  const items = outline(sql, "SQLite");
  assert.equal(items.length, 2);
  assert.deepEqual(
    items[0].parts.map((p) => p.label),
    ["Select", "From", "Left join", "Where", "Order by"],
  );
  assert.equal(items[0].line, 2);
  assert.equal(items[0].parts[2].line, 4);
  assert.equal(currentStatement(items, sql.indexOf("select id")), items[0]);
  assert.equal(currentStatement(items, sql.length), items[1]);
  assert.equal(
    sql.slice(items[1].from, items[1].to),
    "update users set active=0 where id=1;",
  );
  assert.equal(currentStatement(items, 1), null);
});

test("quoted delimiters do not split statements across dialects", async () => {
  const { outline } = await load();
  for (const [engine, sql] of [
    ["PostgreSQL", "select $tag$a;b$tag$; select 2;"],
    ["MySQL", "select `a;b` from t; select 'it''s;ok';"],
    ["SQLite", "select [a;b] from t; /* ; */ select 2;"],
  ]) {
    const items = outline(sql, engine);
    assert.equal(items.length, 2, engine);
    assert.match(sql.slice(items[1].from), /^select/);
  }
});

test("automatic targeting refuses uncertain boundaries and oversized documents", async () => {
  const { outline } = await load();
  for (const text of [
    "create trigger t after insert on a begin delete from x; end;",
    "delimiter //\ncreate procedure f() begin select 1; end//",
    "select 1 /*! ; delete from t */;",
    "select (1; delete from t;",
    "select 1;".repeat(20000),
  ]) {
    assert.throws(() => outline(text, "SQLite"), /select|limit/i);
  }
  assert.throws(
    () => outline("select 4--2; delete from a;", "MySQL"),
    /select/i,
  );
});

test("plan only uses plain explain for a single supported read", async () => {
  const { explain } = await load();
  for (const [engine, prefix] of [
    ["PostgreSQL", "EXPLAIN "],
    ["MySQL", "EXPLAIN "],
    ["SQLite", "EXPLAIN QUERY PLAN "],
  ]) {
    assert.equal(
      explain("select id from a;", engine),
      prefix + "select id from a;",
    );
    for (const sql of [
      "select 1;delete from t",
      "delete from t",
      "explain analyze select 1",
      "select * into x from a",
      "select * from t for update",
      "select evil()",
      "select 1 /*! into outfile 'x' */",
    ]) {
      assert.throws(() => explain(sql, engine), /select/i);
    }
  }
});

test("current statement keeps the caret after a separator on the preceding query", async () => {
  const { statementAt, outline, currentStatement } = await load();
  for (const engine of ["SQLite", "PostgreSQL", "MySQL"]) {
    const first = "select 'a;b' as label;";
    const second = "delete from orders;";
    for (const gap of ["", "   ", "  \n  ", "\t\r\n", "  -- note\n"]) {
      const sql = first + gap + second;
      const pos = first.length + gap.match(/^[ \t]*/)[0].length;
      assert.equal(statementAt(sql, engine, first.length), first);
      if (gap.includes("\n")) {
        assert.equal(statementAt(sql, engine, pos), first);
        assert.equal(
          statementAt(sql, engine, sql.lastIndexOf("\n") + 1),
          second,
        );
        const items = outline(sql, engine);
        assert.equal(currentStatement(items, pos), items[0]);
      }
      assert.equal(statementAt(sql, engine, sql.indexOf(second) + 1), second);
    }
    assert.equal(statementAt(first + "  \n", engine, first.length + 3), first);
  }
});

test("current statement rejects ambiguous gaps, comments and cross-statement selections", async () => {
  const { statementAt } = await load();
  const first = "select 1;",
    next = "delete from orders;";
  assert.throws(
    () => statementAt(first + "\n\n" + next, "SQLite", first.length + 1),
    /cursor/i,
  );
  assert.throws(
    () =>
      statementAt(first + " -- comment\n" + next, "SQLite", first.length + 6),
    /cursor/i,
  );
  assert.throws(
    () => statementAt(first + next, "SQLite", 0, first.length + 1),
    /selection/i,
  );
  assert.equal(
    statementAt(
      first + next,
      "SQLite",
      first.length,
      first.length + next.length,
    ),
    next,
  );
  assert.equal(statementAt(first + next, "SQLite", 1, first.length), first);
  assert.throws(
    () => statementAt(first, "SQLite", first.length + 1),
    /cursor/i,
  );
});

test("the editor reuses parsed statements only for the same document and dialect", async () => {
  const { documentStatement } = await load();
  const { Text } = await import("@codemirror/state");
  const doc = Text.of(["select 1;", "select 2;"]);
  assert.equal(documentStatement(doc, "SQLite", 2, 2), "select 1;");
  assert.equal(documentStatement(doc, "SQLite", 14, 14), "select 2;");
  const edited = doc.replace(7, 8, Text.of(["3"]));
  assert.equal(documentStatement(edited, "SQLite", 2, 2), "select 3;");
  assert.equal(documentStatement(doc, "SQLite", 2, 2), "select 1;");
  const dialectSpecific = Text.of(["select 1--x;", "select 2;"]);
  assert.match(documentStatement(dialectSpecific, "SQLite", 2, 2), /^select 1/);
  assert.throws(
    () => documentStatement(dialectSpecific, "MySQL", 2, 2),
    /boundaries/i,
  );
});
