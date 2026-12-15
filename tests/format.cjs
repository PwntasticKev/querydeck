const { test } = require("node:test");
const assert = require("node:assert/strict");

test("bundled formatters preserve the three editor dialects", async () => {
  const { format } = await import("sql-formatter");
  const { formatSql } = await import("../ui/format.mjs");
  for (const [engine, sql] of [
    ["PostgreSQL", "SELECT payload->>'name' FROM users WHERE id = $1"],
    ["SQLite", "SELECT [id], name FROM customers LIMIT 100;"],
    ["MySQL", "SELECT `order` FROM events WHERE id = ? LIMIT 25"],
  ]) {
    assert.equal(
      formatSql(sql, engine),
      format(sql, {
        language: engine.toLowerCase(),
        keywordCase: "lower",
      }),
    );
  }
});
