const { test } = require("node:test");
const assert = require("node:assert/strict");

const columns = ["id", "note", "id"];
const rows = [
  ["1", "tab\there", null],
  ["2", 'say "hi"\nbye', "x"],
];

test("TSV quotes cells that contain separators and leaves null empty", async () => {
  const { toTsv } = await import("../ui/copyFormats.mjs");
  assert.equal(
    toTsv(columns, rows),
    'id\tnote\tid\n1\t"tab\there"\t\n2\t"say ""hi""\nbye"\tx',
  );
});

test("JSON keeps repeated headings and nulls", async () => {
  const { toJson } = await import("../ui/copyFormats.mjs");
  assert.deepEqual(JSON.parse(toJson(columns, rows)), [
    { id: "1", note: "tab\there", id_2: null },
    { id: "2", note: 'say "hi"\nbye', id_2: "x" },
  ]);
});

test("INSERT quotes identifiers and literals for each engine", async () => {
  const { toInsert } = await import("../ui/copyFormats.mjs");
  const cols = ['we"ird', "b`q"];
  const data = [["O'Brien \\ path", null]];
  assert.equal(
    toInsert(cols, data, "PostgreSQL", '"public"."t"'),
    `INSERT INTO "public"."t" ("we""ird", "b\`q") VALUES ('O''Brien \\ path', NULL);`,
  );
  assert.equal(
    toInsert(cols, data, "MySQL", ""),
    "INSERT INTO table_name (`we\"ird`, `b``q`) VALUES ('O''Brien \\\\ path', NULL);",
  );
});

test("INSERT refuses binary placeholders instead of copying them as text", async () => {
  const { toInsert } = await import("../ui/copyFormats.mjs");
  assert.throws(
    () => toInsert(["data"], [["[binary · 12 bytes]"]], "SQLite"),
    /Binary values/,
  );
});

test("the value viewer formats only JSON objects and arrays", async () => {
  const { prettyJson, describeValue } = await import("../ui/valueView.mjs");
  assert.equal(prettyJson('{"a":[1,2]}'), '{\n  "a": [\n    1,\n    2\n  ]\n}');
  assert.equal(
    prettyJson(
      '{"id": 9007199254740993, "id": 1.10, "e": "a\\"b,{", "x": {}, "y": [ ]}',
    ),
    '{\n  "id": 9007199254740993,\n  "id": 1.10,\n  "e": "a\\"b,{",\n  "x": {},\n  "y": []\n}',
  );
  assert.equal(prettyJson('"text"'), null);
  assert.equal(prettyJson("42"), null);
  assert.equal(prettyJson("{not json"), null);
  assert.equal(describeValue(null).kind, "null");
  assert.equal(describeValue("[binary · 3 bytes]").kind, "binary");
  assert.deepEqual(describeValue("é\nb"), {
    kind: "text",
    json: null,
    length: 3,
    lines: 2,
  });
});
test("paste accepts one matching TSV row and preserves null and empty values", async () => {
  const { parseRow, toTsv } = await import("../ui/copyFormats.mjs");
  const fields = ["id", "note", "a", "b"];
  const row = ["3", 'tab\t"here"\nnext', "", null];
  assert.deepEqual(parseRow(fields, toTsv(fields, [row])), row);
  assert.deepEqual(parseRow(fields, "4\tx\ty\tz\r\n"), ["4", "x", "y", "z"]);
  assert.throws(() => parseRow(fields, "wrong width"));
  assert.throws(() => parseRow(fields, toTsv(fields, [row, row])));
  assert.throws(() => parseRow(fields, toTsv(fields.toReversed(), [row])));
});

test("CSV quotes commas, quotes and line breaks and keeps null empty", async () => {
  const { toCsv } = await import("../ui/copyFormats.mjs");
  assert.equal(
    toCsv(
      ["a", "b,c"],
      [
        ["x,y", null],
        ['q"', ""],
        ["line\nbreak", "plain"],
      ],
    ),
    'a,"b,c"\r\n"x,y",\r\n"q""",""\r\n"line\nbreak",plain',
  );
});

test("Markdown escapes pipes, keeps rows on one line and marks null", async () => {
  const { toMarkdown } = await import("../ui/copyFormats.mjs");
  assert.equal(
    toMarkdown(
      ["id", "a|b"],
      [
        ["1", "x|y\nz"],
        ["2", null],
      ],
    ),
    "| id | a\\|b |\n| --- | --- |\n| 1 | x\\|y<br>z |\n| 2 | *null* |",
  );
});

test("every listed format renders", async () => {
  const { formats, render } = await import("../ui/copyFormats.mjs");
  for (const { id } of formats)
    assert.equal(
      typeof render(id, { columns: ["a"], rows: [["1"]], engine: "SQLite" }),
      "string",
    );
});

test("sqlName quotes only names that need it", async () => {
  const { sqlName } = await import("../ui/copyFormats.mjs");
  assert.equal(sqlName("customers", "PostgreSQL"), "customers");
  assert.equal(sqlName("order", "PostgreSQL"), '"order"');
  assert.equal(sqlName("UserId", "SQLite"), '"UserId"');
  assert.equal(sqlName("my table", "MySQL"), "`my table`");
});

test("conditions use =, IN and IS NULL as the values need", async () => {
  const { toCondition } = await import("../ui/copyFormats.mjs");
  assert.equal(toCondition("email", ["a@b.c"], "SQLite"), "email = 'a@b.c'");
  assert.equal(
    toCondition("status", ["active", "pending", "active"], "PostgreSQL"),
    "status IN ('active', 'pending')",
  );
  assert.equal(toCondition("note", [null], "MySQL"), "note IS NULL");
  assert.equal(
    toCondition("Order", ["1", null], "MySQL"),
    "(`Order` = '1' OR `Order` IS NULL)",
  );
});
