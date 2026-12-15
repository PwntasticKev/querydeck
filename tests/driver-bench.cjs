// Invoked only by tests/servers.sh in disposable loopback instances.
// The query constructs all 10,000 rows inline. Neither build writes tables.
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { createInterface } = require("node:readline");
const assert = require("node:assert/strict");
const digits = Array.from(
  { length: 10 },
  (_, i) => "SELECT " + i + " AS n",
).join(" UNION ALL ");
const sql =
  "SELECT a.n, b.n, c.n, d.n, 'Account 123', 'Test name', '2026-01-01', 'region', 'owner', 'item', 'active', 'delivery' FROM " +
  ["a", "b", "c", "d"]
    .map((alias) => "(" + digits + ") " + alias)
    .join(" CROSS JOIN ");
async function measure(engine, executable) {
  const db = spawn(executable, [], { stdio: ["pipe", "pipe", "inherit"] });
  const exited = once(db, "exit");
  const lines = createInterface({ input: db.stdout })[Symbol.asyncIterator]();
  async function send(action) {
    db.stdin.write(JSON.stringify({ id: 1, db: "bench", ...action }) + "\n");
    const line = await lines.next();
    assert.ok(!line.done, "Fixture stopped unexpectedly");
    const reply = JSON.parse(line.value);
    if (reply.error) throw Error(engine + " benchmark failed at " + action.op);
    return reply;
  }
  try {
    if (engine === "sqlite") await send({ op: "open", url: ":memory:" });
    else {
      const user = engine === "postgres" ? "postgres" : "root";
      const port = Number(process.env["STRATA_" + engine + "_PORT"]);
      const password = process.env.STRATA_TEST_PASSWORD;
      assert.ok(
        Number.isInteger(port) &&
          port > 0 &&
          port <= 65535 &&
          /^[0-9a-f]{40}$/.test(password),
      );
      const url =
        engine +
        "://" +
        user +
        ":" +
        password +
        "@127.0.0.1:" +
        port +
        "/strata_test?sslmode=require";
      await send({ op: "open", url, ca: process.env.STRATA_TEST_CA });
    }
    const runs = [];
    for (let i = 0; i < 13; i++) {
      const start = performance.now();
      const { ms, data } = await send({ op: "query", sql });
      const elapsed = performance.now() - start;
      assert.equal(data.rows.length, 1000);
      assert.equal(data.rows[0].length, 12);
      assert.equal(data.truncated, true);
      if (i >= 2) runs.push({ driverMs: ms, roundTripMs: elapsed });
    }
    assert.deepEqual((await send({ op: "query", sql: "SELECT 1" })).data.rows, [
      ["1"],
    ]);
    return runs;
  } finally {
    db.stdin.end();
    await exited;
  }
}
async function main() {
  const results = {};
  for (const engine of ["sqlite", "postgres", "mysql"]) {
    const paths = {
      before: "target/perf-base/fixture",
      after: "target/debug/fixture",
    };
    const runs = { before: [], after: [] };
    for (const build of ["before", "after", "after", "before"]) {
      runs[build].push(...(await measure(engine, paths[build])));
    }
    results[engine] = Object.fromEntries(
      Object.entries(runs).map(([build, samples]) => {
        const median = Object.fromEntries(
          ["driverMs", "roundTripMs"].map((key) => {
            const values = samples.map((s) => s[key]).sort((a, b) => a - b);
            const mid = values.length / 2;
            return [key, (values[mid - 1] + values[mid]) / 2];
          }),
        );
        return [build, { median, runs: samples }];
      }),
    );
  }
  console.log(JSON.stringify(results, null, 2));
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
