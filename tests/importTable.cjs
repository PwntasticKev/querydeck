const test = require("node:test");
const assert = require("node:assert/strict");
const source = {
  target: '"main"."users"',
  fields: [["id"], ["name"], ["note"]],
};
const draft = async (text) =>
  (await import("../ui/importTable.mjs")).csvDraft(
    text,
    "users",
    "SQLite",
    source,
  );

test("CSV drafts keep quoted blanks, nulls, commas, quotes and multiline text", async () => {
  assert.equal(
    await draft(
      '\uFEFFid,name,note\r\n1,"A, B",\r\n2,"","O\'Neil\n""ok"""\r\n',
    ),
    `INSERT INTO "main"."users" ("id", "name", "note") VALUES ('1', 'A, B', NULL);
INSERT INTO "main"."users" ("id", "name", "note") VALUES ('2', '', 'O''Neil
"ok"');`,
  );
});
test("reject unknown or duplicate headers, missing fields, broken quotes, empty or oversized CSV", async () => {
  for (const bad of [
    "",
    "id\n",
    "unknown\n1",
    "id,id\n1,2",
    "id,name\n1",
    'name\n"bad',
    "id\n" + "1\n".repeat(10001),
  ])
    await assert.rejects(draft(bad));
});
