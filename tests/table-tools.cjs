const { test } = require("node:test");
const assert = require("node:assert/strict");
const load = () => import("../ui/tableTools.mjs");
test("a projection quotes each column and keeps the qualified target", async () => {
  const { selectionSql } = await load();
  for (const engine of ["SQLite", "PostgreSQL", "MySQL"]) {
    const q = engine === "MySQL" ? "`" : '"';
    const target = q + "Mixed" + q + "." + q + "odd.name" + q;
    assert.equal(
      selectionSql(engine, target, ["order", "x" + q + "y", "東京"]),
      "select\n  t." +
        q +
        "order" +
        q +
        ",\n  t." +
        q +
        "x" +
        q +
        q +
        "y" +
        q +
        ",\n  t." +
        q +
        "東京" +
        q +
        "\nfrom " +
        target +
        " as t\nlimit 100;",
    );
    assert.throws(() =>
      selectionSql(engine, target + "; delete from notes", ["name"]),
    );
    assert.throws(() => selectionSql(engine, target, ["name\0"]));
    assert.throws(() => selectionSql(engine, target, []));
  }
});
test("only sequential table navigation sends a cursor, independent of display order", async () => {
  const { nextAnchor: anchor } = await load();
  const nextAnchor = (tab, offset, engine = "SQLite") =>
    anchor(tab, offset, engine);
  const tab = {
    kind: "table",
    offset: 100,
    fields: [
      ["name", "TEXT", "0"],
      ["id", "INTEGER", "1"],
    ],
    grid: {
      columns: ["name", "id"],
      rows: [
        ["x", "10"],
        ["y", "9007199254740993"],
      ],
      target: '"main"."events"',
      truncated: true,
    },
  };
  assert.deepEqual(nextAnchor(tab, 200), {
    target: tab.grid.target,
    column: "id",
    value: "9007199254740993",
  });
  for (const engine of ["PostgreSQL", "MySQL"]) {
    assert.equal(nextAnchor(tab, 200, engine), undefined);
    assert.equal(
      nextAnchor({ ...tab, offset: 179900 }, 180000, engine).value,
      "9007199254740993",
    );
  }
  const reloaded = {
    ...tab,
    after: nextAnchor(tab, 200),
    offset: 200,
    grid: { ...tab.grid, truncated: false },
  };
  assert.deepEqual(nextAnchor(reloaded, 200), reloaded.after);
  assert.equal(nextAnchor(reloaded, 100), undefined);
  for (const id of ["-0", "01", "12345678901234567890"]) {
    assert.equal(
      nextAnchor({ ...tab, grid: { ...tab.grid, rows: [["x", id]] } }, 200),
      undefined,
    );
  }
  for (const n of [0, 100, 300]) assert.equal(nextAnchor(tab, n), undefined);
  for (const extra of [
    { kind: "view" },
    { fields: [...tab.fields, ["k", "INTEGER", "1"]] },
    { grid: { ...tab.grid, rows: [["x", null]] } },
    { grid: { ...tab.grid, truncated: false } },
  ])
    assert.equal(nextAnchor({ ...tab, ...extra }, 200), undefined);
});
