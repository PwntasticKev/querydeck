// Run only under tests/servers.sh. Relay opaque TLS bytes over loopback,
// delaying each direction by 10ms without changing OS network settings.
const net = require("node:net");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { createInterface } = require("node:readline");
const assert = require("node:assert/strict");
const host = "127.0.0.1";
const delay = 10;
const query = process.argv.includes("--query");
async function proxy(port) {
  const server = net.createServer((client) => {
    const upstream = net.connect({ host, port });
    for (const [from, to] of [
      [client, upstream],
      [upstream, client],
    ]) {
      from.setNoDelay();
      from.on("data", (bytes) =>
        setTimeout(() => {
          if (!to.destroyed) to.write(bytes);
        }, delay),
      );
      from.on("close", () => to.destroy());
      from.on("error", () => to.destroy());
    }
  });
  server.listen(0, host);
  await once(server, "listening");
  return server;
}
async function trial(engine, port, build) {
  const fixture = spawn(
    "target/" +
      (build === "before" ? (query ? "flow-base" : "actions-base") : "debug") +
      "/fixture",
    [],
  );
  const done = once(fixture, "close");
  const lines = createInterface({ input: fixture.stdout })[
    Symbol.asyncIterator
  ]();
  let id = 0;
  async function send(action) {
    fixture.stdin.write(
      JSON.stringify({ db: "latency", id: ++id, ...action }) + "\n",
    );
    const line = await lines.next();
    assert.ok(!line.done);
    const response = JSON.parse(line.value);
    if (response.error) throw Error(engine + " " + action.op + " failed");
    return response.data;
  }
  const password = process.env.STRATA_TEST_PASSWORD;
  assert.match(password, /^[0-9a-f]{40}$/);
  const user = engine === "postgres" ? "postgres" : "root";
  try {
    await send({
      op: "open",
      url:
        engine +
        "://" +
        user +
        ":" +
        password +
        "@" +
        host +
        ":" +
        port +
        "/strata_test?sslmode=require",
      ca: process.env.STRATA_TEST_CA,
    });
    const samples = [];
    for (let i = 0; i < 6; i++) {
      const start = performance.now();
      const data = await send(
        query
          ? {
              op: "query",
              sql: "SELECT id, body FROM events ORDER BY id LIMIT 100 OFFSET 100",
              source: "events",
            }
          : { op: "page", table: "events", offset: 100 },
      );
      const elapsed = performance.now() - start;
      assert.equal(data.rows.length, 100);
      if (query) {
        assert.ok(data.target);
        assert.equal(data.fields[0][2], "1");
      }
      assert.equal(data.rows[0][0], "9007199254741196");
      if (i) samples.push(elapsed);
    }
    return samples;
  } finally {
    fixture.stdin.end();
    await done;
  }
}
async function main() {
  const results = {};
  for (const engine of ["postgres", "mysql"]) {
    const port = Number(process.env["STRATA_" + engine + "_PORT"]);
    assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
    const relay = await proxy(port);
    try {
      const record = { before: [], after: [] };
      for (const build of ["before", "after", "after", "before"])
        record[build].push(
          ...(await trial(engine, relay.address().port, build)),
        );
      results[engine] = Object.fromEntries(
        Object.entries(record).map(([key, runs]) => {
          const sorted = runs.toSorted((a, b) => a - b);
          return [key, { runs, median: (sorted[4] + sorted[5]) / 2 }];
        }),
      );
    } finally {
      relay.close();
    }
  }
  console.log(JSON.stringify({ oneWayDelayMs: delay, results }, null, 2));
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
