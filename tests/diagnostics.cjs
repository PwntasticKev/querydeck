const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const load = () => import("../ui/diagnostics.mjs");

const about = {
  version: "1.2.3",
  os: "macOS",
  web: "WebKit 605",
  engine: "MySQL",
};
// Everything a user would not want to see in a copied report.
const secrets = [
  "select * from payroll where ssn = '078-05-1120'",
  "hunter2",
  "db.internal.example",
  "kay_smith",
  "/Users/kay/Documents/clients.sqlite",
  "C:\\Users\\kay\\clients.sqlite",
];
const text = secrets.join(" ");

beforeEach(async () => (await load()).clearDiagnostics());

const fullReport = async () => {
  const d = await load();
  return d.report(about, d.recentErrors(), d.slowRequests());
};
function assertClean(output) {
  for (const secret of secrets)
    for (const word of secret.split(/[\s'\\/=]+/).filter((w) => w.length > 5))
      assert.ok(!output.includes(word), `${word} leaked into: ${output}`);
}

test("no message, name, stack or thrown value reaches the report", async () => {
  const d = await load();
  const fake = (fields) => Object.assign(new Error(text), fields);
  const thrown = [
    fake({}),
    fake({ name: text }),
    fake({ stack: `Error: ${text}\n    at ${text} (${secrets[4]}:1:2)` }),
    fake({ stack: `${text}@${secrets[4]}:3:4\n${secrets[4]}/app.js:9:9` }),
    fake({
      message: `Cannot read properties of undefined (reading '${text}')`,
    }),
    fake({ message: `undefined is not an object (evaluating '${text}')` }),
    fake({
      message: `Minified React error #31; visit https://react.dev/errors/31?args[]=${text}`,
    }),
    fake({ message: `${text} is not a function` }),
    fake({ message: { toString: () => text } }),
    text,
    { message: text, name: text },
    new Proxy(
      {},
      {
        get() {
          throw new Error(text);
        },
      },
    ),
    null,
    undefined,
    new SyntaxError(`Unexpected token in JSON: ${text}`),
  ];
  for (const area of [...Object.keys(d.areas), text])
    for (const error of thrown) {
      d.noteError(area, error);
      assertClean(JSON.stringify(d.recentErrors()[0]));
      assertClean(await fullReport());
    }
});

test("no part of a request or its reply reaches the report", async () => {
  const d = await load();
  const reply = { id: 1, ms: 4321.4, error: text, data: { rows: [[text]] } };
  d.noteReply("query", reply);
  d.noteReply(text, reply);
  d.noteReply("query", { ...reply, crashed: text });
  d.noteReply("query", { ...reply, crashed: secrets[4] + ".rs:1" });
  d.noteReply("query", { ...reply, crashed: { text } });
  const output = await fullReport();
  assertClean(output);
  assertClean(JSON.stringify([d.recentErrors(), d.slowRequests()]));
  assert.match(output, /query: 4\.32 s, failed/);
  assert.match(output, /other: 4\.32 s, failed/);
  assert.equal(d.recentErrors().length, 3);
});

test("useful facts are kept: the area, the kind and our own positions", async () => {
  const d = await load();
  const error = new TypeError(
    "Cannot read properties of undefined (reading 'x')",
  );
  error.stack = [
    "TypeError: Cannot read properties of undefined (reading 'x')",
    "    at Xt (strata://localhost/app.js:12:3456)",
    "    at https://strata.localhost/app.js:7:89",
  ].join("\n");
  d.noteError("results", error);
  assert.equal(
    d.errorLine(d.recentErrors()[0]),
    "Results: Used a missing value (TypeError) at app.js 12:3456, 7:89",
  );
  // Safari's engine words both the message and the stack differently.
  const webkit = new TypeError("undefined is not an object (evaluating 'e.x')");
  webkit.stack =
    "Xt@strata://localhost/app.js:12:3456\n@strata://localhost/app.js:7:89";
  assert.deepEqual(d.describeError(webkit), {
    kind: "Used a missing value (TypeError)",
    where: "app.js 12:3456, 7:89",
  });
  const react = new Error("Minified React error #31; visit https://react.dev");
  assert.equal(d.describeError(react).kind, "React error 31");
  d.noteReply("page", { crashed: "bridge.rs:210", error: "x", retired: true });
  assert.equal(
    d.errorLine(d.recentErrors()[0]),
    "Connection: Stopped during page at bridge.rs:210",
  );
});

test("only slow requests are kept, and both lists stay short", async () => {
  const d = await load();
  d.noteReply("catalog", { ms: d.SLOW_MS - 1 });
  d.noteReply("pick", {});
  d.noteReply("query", { ms: NaN });
  assert.deepEqual(d.slowRequests(), []);
  for (let i = 0; i < 500; i++) {
    d.noteReply("query", { ms: 2000 + i, cancelled: i % 2 === 1 });
    d.noteError("app", new Error());
  }
  assert.equal(d.slowRequests().length, 20);
  assert.equal(d.recentErrors().length, 20);
  assert.equal(d.slowRequests()[0].ms, 2499);
  assert.equal(d.slowRequests()[0].outcome, "Cancelled");
});

test("an ordinary database error is not an internal error", async () => {
  const d = await load();
  d.noteReply("query", { ms: 3, error: "no such table: payroll" });
  assert.deepEqual(d.recentErrors(), []);
});

test("the web engine is named without the rest of the user agent", async () => {
  const { webEngine } = await load();
  const base =
    "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko)";
  assert.equal(
    webEngine(base + " Chrome/130.0.0.0 Safari/537.36 Edg/130.0.2849.80"),
    "WebView2 130.0.2849.80",
  );
  assert.equal(
    webEngine(
      "Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko)",
    ),
    "WebKit 605.1.15",
  );
  assert.equal(webEngine(text), "Unknown");
});

test("a lost connection or a failed export leaks nothing either", async () => {
  const d = await load();
  const ms = 6000;
  const replies = {
    query: {
      error: `The connection was lost. Details: ${text}`,
      lost: { sent: true },
    },
    exportquery: { error: `Could not write ${text}`, lost: { sent: false } },
    exporttable: { error: text, crashed: "export.rs:7", retired: true },
    open: { error: `Could not reach ${text}` },
  };
  for (const [op, reply] of Object.entries(replies))
    d.noteReply(op, { id: 1, ms, ...reply });
  const output = await fullReport();
  assertClean(output);
  assertClean(JSON.stringify([d.recentErrors(), d.slowRequests()]));
  assert.match(output, /exportquery: 6\.00 s, failed/);
  assert.match(output, /Stopped during exporttable at export\.rs:7/);
  // A loss is the network's doing, not an internal error.
  assert.equal(d.recentErrors().length, 1);
});
