const assert = require("node:assert/strict");
const test = require("node:test");
const { spawn } = require("node:child_process");
const { createInterface } = require("node:readline");

test("table script restores all rows, types and indexes before enabling triggers", async (t) => {
  const child = spawn(require("./fixture-path.cjs"));
  t.after(() => child.stdin.end());
  const replies = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  let id = 0;
  async function call(op, args = {}) {
    child.stdin.write(
      JSON.stringify({ op, db: "test", id: ++id, ...args }) + "\n",
    );
    const reply = JSON.parse((await replies.next()).value);
    assert.ifError(reply.error);
    return reply.data;
  }
  const query = (sql) => call("query", { sql });
  await call("open", { url: ":memory:" });
  await query(`CREATE TABLE "my table"(a INTEGER, b, c AS (a+1));
    CREATE INDEX by_a ON "my table"(a);
    INSERT INTO "my table" VALUES(1,X'00ff'),(2,'O''Neil'),(3,null),(4,1.0),(5,'x'||char(0)||'y');
    WITH RECURSIVE n(x) AS (VALUES(6) UNION ALL SELECT x+1 FROM n WHERE x<1200)
    INSERT INTO "my table" SELECT x, x FROM n;
    CREATE TRIGGER stamp AFTER INSERT ON "my table" BEGIN UPDATE "my table" SET b=0; END;`);
  const { sql } = await call("tablescript", { table: "my table" });
  await query('DROP TABLE "my table"');
  await query(sql);
  assert.deepEqual(
    (await query('SELECT count(*),max(c) FROM "my table"')).rows,
    [["1200", "1201"]],
  );
  assert.deepEqual(
    (
      await query(
        'SELECT typeof(b),hex(b) FROM "my table" WHERE a<=5 ORDER BY a',
      )
    ).rows,
    [
      ["blob", "00FF"],
      ["text", "4F274E65696C"],
      ["null", ""],
      ["real", "312E30"],
      ["text", "780079"],
    ],
  );
  assert.equal(
    (await call("details", { table: "my table" })).indexes[0][0],
    "by_a",
  );
});
