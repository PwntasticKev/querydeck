// Run via tests/servers.sh with QUERYDECK_DEEP=1 on macOS.
// Each timed process owns a fresh synthetic table and one local connection.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { createInterface } = require("node:readline");
const digits = Array.from(
  { length: 10 },
  (_, i) => "SELECT " + i + " AS n",
).join(" UNION ALL ");
const source = ["a", "b", "c", "d", "e"]
  .map((x) => "(" + digits + ") " + x)
  .join(" CROSS JOIN ");
const key = "a.n+10*b.n+100*c.n+1000*d.n+10000*e.n+100000*f.n+1";
const fill =
  "INSERT INTO bench_events SELECT " +
  key +
  ", 'sample' FROM " +
  source +
  " CROSS JOIN (SELECT 0 AS n UNION ALL SELECT 1 AS n) f ORDER BY 1";

function open(engine) {
  if (engine === "sqlite") return { op: "open", url: ":memory:" };
  const port = Number(process.env["STRATA_" + engine + "_PORT"]);
  const pass = process.env.STRATA_TEST_PASSWORD;
  assert.ok(
    Number.isInteger(port) &&
      port > 0 &&
      port <= 65535 &&
      /^[0-9a-f]{40}$/.test(pass),
  );
  const user = engine === "postgres" ? "postgres" : "root";
  return {
    op: "open",
    url:
      engine +
      "://" +
      user +
      ":" +
      pass +
      "@127.0.0.1:" +
      port +
      "/strata_test?sslmode=require",
    ca: process.env.STRATA_TEST_CA,
  };
}
async function run(engine, build, index) {
  const { nextAnchor } = await import("../ui/tableTools.mjs");
  const dialect = { sqlite: "SQLite", postgres: "PostgreSQL", mysql: "MySQL" }[
    engine
  ];
  const anchor = (grid, offset) =>
    build === "before"
      ? undefined
      : nextAnchor(
          { kind: "table", grid, offset, fields: grid.fields },
          offset + 100,
          dialect,
        );
  const executable =
    build === "before" ? "target/daily-base/fixture" : "target/debug/fixture";
  const child = spawn("/usr/bin/time", ["-l", executable]);
  const exit = once(child, "close");
  let usage = "";
  child.stderr.on("data", (bytes) => (usage += bytes));
  const replies = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  async function send(request) {
    child.stdin.write(JSON.stringify({ db: "test", id: 1, ...request }) + "\n");
    const reply = await replies.next();
    assert.ok(!reply.done, "Fixture stopped");
    const response = JSON.parse(reply.value);
    if (response.error)
      throw Error(
        engine +
          " " +
          request.op +
          " failed" +
          (request.op === "open" ? "" : ": " + response.error),
      );
    return response.data;
  }
  const table = "bench_events_" + index;
  const query = (sql) =>
    send({ op: "query", sql: sql.replaceAll("bench_events", table) });
  const page = (offset, after) => send({ op: "page", table, offset, after });
  const samples = { first: [], shallow: [], deep: [], point: [], bulk: [] };
  try {
    await send(open(engine));
    await query(
      "CREATE TABLE bench_events (id INTEGER PRIMARY KEY, body VARCHAR(40))",
    );
    await query(fill);
    if (engine === "postgres") await query("ANALYZE bench_events");
    const previous = await page(179900);
    const cursor = anchor(previous, 179900);
    if (build === "after") assert.equal(cursor.value, "180000");
    async function measure(kind, i, fn) {
      const start = performance.now();
      const result = await fn();
      if (i > 0) samples[kind].push(performance.now() - start);
      return result;
    }
    for (let i = 0; i < 9; i++) {
      const first = await measure("first", i, () => page(0));
      assert.equal(first.rows[0][0], "1");
      const shallow = await measure("shallow", i, () =>
        page(100, anchor(first, 0)),
      );
      assert.equal(shallow.rows[0][0], "101");
      const deep = await measure("deep", i, () => page(180000, cursor));
      assert.equal(deep.rows.length, 100);
      assert.ok(deep.rows.every(([id], j) => id === String(180001 + j)));
      assert.equal(deep.truncated, true);
      const point = await measure("point", i, () =>
        query("SELECT body FROM bench_events WHERE id=180001"),
      );
      assert.deepEqual(point.rows, [["sample"]]);
    }
    if (engine === "postgres") {
      for (let i = 0; i < 4; i++) {
        const bulk = await measure("bulk", i, () =>
          query("SELECT id,repeat(body,24) FROM bench_events ORDER BY id"),
        );
        assert.equal(bulk.rows.length, 1000);
        assert.equal(bulk.rows[999][0], "1000");
        assert.ok(bulk.truncated);
      }
      assert.deepEqual((await query("SELECT 1")).rows, [["1"]]);
    }
    // Distinguish key-based reads from an accidental OFFSET fallback.
    await query("DELETE FROM bench_events WHERE id=1");
    const shifted = await page(180000, cursor);
    assert.equal(shifted.rows[0][0], build === "before" ? "180002" : "180001");
    await query("DROP TABLE bench_events");
  } finally {
    // The enclosing server harness removes both data directories on failure.
    child.stdin.end();
    await exit;
  }
  const peak = usage.match(/(\d+)\s+maximum resident set size/);
  assert.ok(peak, "Requires macOS time -l");
  return { ...samples, peakMiB: Number(peak[1]) / 1048576 };
}
function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const half = (values.length - 1) / 2;
  return (sorted[Math.floor(half)] + sorted[Math.ceil(half)]) / 2;
}
async function main() {
  const results = {};
  for (const engine of ["sqlite", "postgres", "mysql"]) {
    const runs = { before: [], after: [] };
    for (const [index, build] of [
      "before",
      "after",
      "after",
      "before",
    ].entries()) {
      runs[build].push(await run(engine, build, index));
    }
    results[engine] = Object.fromEntries(
      Object.entries(runs).map(([name, entries]) => {
        const summary = Object.fromEntries(
          Object.keys(entries[0]).map((k) => [
            k,
            median(entries.flatMap((e) => e[k])),
          ]),
        );
        return [name, { summary, entries }];
      }),
    );
  }
  console.log(JSON.stringify(results, null, 2));
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
