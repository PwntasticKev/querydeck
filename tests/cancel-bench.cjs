// Run only from servers.sh with the disposable TLS instances.
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { createInterface } = require("node:readline");
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");

async function trial(engine, build) {
  const port = Number(process.env["STRATA_" + engine + "_PORT"]);
  const password = process.env.STRATA_TEST_PASSWORD;
  assert.ok(
    Number.isInteger(port) &&
      port > 0 &&
      port <= 65535 &&
      /^[0-9a-f]{40}$/.test(password),
  );
  const user = engine === "postgres" ? "postgres" : "root";
  const url =
    engine +
    "://" +
    user +
    ":" +
    password +
    "@127.0.0.1:" +
    port +
    "/strata_test?sslmode=require";
  const proc = spawn(
    "target/" + (build === "before" ? "pass-base" : "debug") + "/fixture",
  );
  const exit = once(proc, "exit");
  const input = createInterface({ input: proc.stdout })[Symbol.asyncIterator]();
  const send = (id, op, props) =>
    proc.stdin.write(JSON.stringify({ id, op, db: engine, ...props }) + "\n");
  const read = async () => JSON.parse((await input.next()).value);
  try {
    send(1, "open", { url, ca: process.env.STRATA_TEST_CA });
    assert.equal((await read()).error, undefined);
    send(2, "query", {
      sql:
        engine === "postgres"
          ? "SELECT pg_sleep(0.8)"
          : "SELECT 1 WHERE sleep(0.8)=0",
    });
    await delay(100);
    const start = performance.now();
    send(3, "cancel", { requestId: 2 });
    send(4, "query", { sql: "SELECT 42" });
    const replies = [await read(), await read(), await read()].sort(
      (a, b) => a.id - b.id,
    );
    const elapsed = performance.now() - start;
    if (build === "after") assert.equal(replies[0].cancelled, true);
    else assert.match(replies[1].error, /keeps running/);
    assert.deepEqual(replies[2].data.rows, [["42"]]);
    return elapsed;
  } finally {
    proc.stdin.end();
    await exit;
  }
}
async function main() {
  const timings = {};
  for (const engine of ["postgres", "mysql"]) {
    const results = { before: [], after: [] };
    for (let i = 0; i < 5; i++)
      for (const build of i % 2 ? ["after", "before"] : ["before", "after"])
        results[build].push(await trial(engine, build));
    timings[engine] = results;
  }
  console.log(JSON.stringify(timings, null, 2));
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
