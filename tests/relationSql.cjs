const { test } = require("node:test");
const assert = require("node:assert/strict");
const load = () => import("../ui/relationSql.mjs");

test("query drafts quote literal names, including dots and delimiters", async () => {
  const { quote, querySql } = await load();
  assert.equal(quote('a"b.c', "PostgreSQL"), '"a""b.c"');
  assert.equal(quote("a`b", "MySQL"), "`a``b`");
  assert.equal(
    querySql("order", "SQLite"),
    'select * from "main"."order" limit 100;',
  );
  assert.equal(
    querySql("order", "PostgreSQL", '"my""schema"."order"'),
    'select * from "my""schema"."order" limit 100;',
  );
  for (const bad of [null, "", "x\0y", "a\nb", "\uFFFD"])
    assert.throws(() => quote(bad, "SQLite"));
  assert.throws(() => quote("a", "Unknown"));
});

test("destructive drafts remove rows or the table, never accepting raw SQL", async () => {
  const { destructiveSql } = await load();
  const { reviewReason } = await import("../ui/manual.mjs");
  for (const [engine, action, expected] of [
    ["SQLite", "truncate", 'DELETE FROM "main"."orders";'],
    ["PostgreSQL", "truncate", 'TRUNCATE TABLE "orders";'],
    ["MySQL", "drop", "DROP TABLE `orders`;"],
  ]) {
    const draft = destructiveSql("orders", engine, action);
    assert.equal(draft, expected);
    assert.ok(reviewReason(draft));
  }
  assert.throws(() => destructiveSql("orders", "SQLite", "invalid"));
  for (const bad of [
    '"public"."other"',
    '"a"; DROP TABLE b; --"."orders"',
    '"a"."b"."orders"',
    "",
  ]) {
    assert.throws(() => destructiveSql("orders", "PostgreSQL", "drop", bad));
  }
});

test("Java fields handle reserved words, collisions, punctuation and SQL types", async () => {
  const { javaClass } = await load();
  const result = javaClass("9_order_items", [
    ["class", "integer", "1"],
    ["item_id", "bigint unsigned", "0"],
    ["item id", "text", "0"],
    ["itemId2", "numeric(14, 2)", "0"],
    ["created_at", "timestamp(3) with time zone", "0"],
    ["payload", "bytea", "0"],
    ["is_open", "boolean", "0"],
    ["ref", "uuid", "0"],
    ["1", "date", "0"],
    ["東京", "timestamp", "0"],
    ["+++", "", "0"],
  ]);
  assert.match(result, /public class Table9OrderItems/);
  for (const field of [
    "Long class_",
    "java.math.BigInteger itemId",
    "String itemId2",
    "java.math.BigDecimal itemId22",
    "java.time.OffsetDateTime createdAt",
    "byte[] payload",
    "Boolean isOpen",
    "java.util.UUID ref",
    "java.time.LocalDate field1",
    "java.time.LocalDateTime 東京",
    "String field",
  ])
    assert.ok(result.includes("public " + field + ";"), field);
  assert.throws(() => javaClass("orders", []));
  assert.throws(() => javaClass("orders", [[null, "int"]]));
});

test("INSERT preserves identifiers, nulls, large numbers and apostrophes", async () => {
  const { insertSql } = await load();
  const grid = {
    columns: ["id", 'a"b'],
    rows: [
      ["9007199254740993", "O'Brien"],
      [null, ""],
    ],
  };
  assert.equal(
    insertSql("items", "SQLite", grid),
    [
      `INSERT INTO "main"."items" ("id", "a""b") VALUES ('9007199254740993', 'O''Brien');`,
      `INSERT INTO "main"."items" ("id", "a""b") VALUES (NULL, '');`,
    ].join("\n"),
  );
  assert.equal(insertSql("items", "SQLite", { ...grid, rows: [] }), "");
});

test("INSERT refuses incomplete and ambiguous grid data", async () => {
  const { insertSql } = await load();
  const base = { columns: ["value"], rows: [["example"]] };
  for (const override of [
    { truncated: true },
    { columns: ["a", "a"], rows: [["x", "y"]] },
    { rows: [[]] },
    { rows: [[12]] },
    { rows: [["<3 binary bytes>"]] },
    { rows: [["[binary · 4 bytes]"]] },
    { rows: [["x\0y"]] },
    { rows: [["\uFFFD"]] },
  ])
    assert.throws(() => insertSql("items", "SQLite", { ...base, ...override }));
});

test("SQL literals preserve slashes and CR regardless of connection escape settings", async () => {
  const { insertSql } = await load();
  const grid = { columns: ["v"], rows: [["a\\b'\r"]] };
  assert.ok(
    insertSql("items", "MySQL", grid).endsWith(
      "VALUES (CONVERT(X'615c62270d' USING utf8mb4));",
    ),
  );
  assert.ok(
    insertSql("items", "PostgreSQL", grid).endsWith("VALUES (E'a\\\\b''\\r');"),
  );
  assert.ok(
    insertSql("items", "SQLite", grid).endsWith(
      "VALUES ('a\\b''' || char(13) || '');",
    ),
  );
});
