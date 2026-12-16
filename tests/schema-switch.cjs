const { test } = require("node:test");
const assert = require("node:assert/strict");

test("only connected server sessions can switch", async () => {
  const { canSwitch, schemaWord } = await import("../ui/schemaSwitch.mjs");
  const tables = [];
  assert.equal(canSwitch({ engine: "SQLite", tables }), false);
  assert.equal(canSwitch({ engine: "MySQL", tables }), true);
  assert.equal(canSwitch({ engine: "MySQL" }), false);
  assert.equal(
    canSwitch({ engine: "PostgreSQL", tables, retired: true }),
    false,
  );
  assert.equal(schemaWord("MySQL"), "database");
  assert.equal(schemaWord("PostgreSQL"), "schema");
});

test("notes explain closed tabs, search_path and transactions", async () => {
  const { switchNotes } = await import("../ui/schemaSwitch.mjs");
  const mysql = switchNotes({ engine: "MySQL", tableTabs: 0 });
  assert.equal(mysql.length, 1);
  assert.match(mysql[0], /new database/);
  const pg = switchNotes({
    engine: "PostgreSQL",
    tableTabs: 2,
    transaction: "open",
  });
  assert.deepEqual(pg.slice(1), [
    "The 2 open table tabs on this connection close.",
    "The schema goes first in search_path and the rest of the path is kept.",
    "A transaction is open. Rolling it back undoes the switch.",
  ]);
});
