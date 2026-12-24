const { test } = require("node:test");
const assert = require("node:assert/strict");
const load = () => import("../ui/engines.mjs");
function fields(host = "db.example.invalid") {
  return new URLSearchParams({
    name: "",
    user: "demo",
    host,
    database: "sample",
    password: "dummy:@#",
    port: "5432",
    ca: "/tmp/example.pem",
  });
}
test("every remote preset requires TLS and keeps passwords out of profiles", async () => {
  const { connection, engines } = await load();
  for (const provider of engines.filter((p) => p.port)) {
    const input = fields();
    input.set("port", provider.port);
    const { url, profile } = connection(
      input,
      provider,
      "one",
      !!provider.aurora,
      false,
    );
    assert.equal(profile.tls, true);
    assert.equal(profile.provider, provider.name);
    assert.equal(profile.ca, "/tmp/example.pem");
    assert.equal(new URL(url).searchParams.get("sslmode"), "require");
    assert.equal(decodeURIComponent(new URL(url).password), "dummy:@#");
    assert.ok(!JSON.stringify(profile).includes("dummy"));
  }
});
test("RDS always verifies TLS and rejects invalid endpoints or CA paths", async () => {
  const { connection, engines } = await load();
  const make = (f) => connection(f, engines[1], null, true, false);
  assert.equal(make(fields("localhost")).profile.tls, true);
  assert.throws(() => make(fields("https://host/path")), /hostname/);
  const input = fields();
  input.set("ca", "relative.pem");
  assert.throws(() => make(input), /absolute/);
});
test("failed probes still close the temporary worker", async () => {
  const { testConnection } = await load();
  const calls = [];
  await assert.rejects(
    testConnection(
      async (op, { db }) => {
        calls.push([op, db]);
        if (op === "test") throw new Error("unavailable");
      },
      { profile: {}, url: ":memory:" },
    ),
    /unavailable/,
  );
  assert.deepEqual(
    calls.map(([op]) => op),
    ["test", "close"],
  );
  assert.equal(calls[0][1], calls[1][1]);
});

test("Windows accepts absolute drive and share paths for SQLite and CA bundles", async () => {
  const { connection, engines } = await load();
  for (const path of [
    String.raw`D:\Data Sets\東京.sqlite`,
    "D:/Data Sets/東京.sqlite",
    String.raw`\\server\share\東京.sqlite`,
  ]) {
    const input = new URLSearchParams({ name: "", path });
    const { profile, url } = connection(input, engines[0], null, false, true);
    assert.equal(profile.name, "東京.sqlite");
    assert.equal(profile.path, path);
    assert.equal(url, path);
  }
  const input = fields();
  const pem = String.raw`C:\Trusted Certificates\bundle.pem`;
  input.set("ca", pem);
  assert.equal(connection(input, engines[1], null, true, true).profile.ca, pem);
});
test("Windows rejects relative, device and incomplete share paths before connecting", async () => {
  const { connection, engines } = await load();
  for (const path of [
    "D:data.db",
    "data.db",
    "/data.db",
    String.raw`\data.db`,
    String.raw`\\server`,
    String.raw`\\.\pipe\example`,
  ]) {
    const input = fields();
    input.set("path", path);
    input.set("ca", path);
    assert.throws(
      () => connection(input, engines[0], null, false, true),
      /absolute/,
    );
    assert.throws(
      () => connection(input, engines[1], null, false, true),
      /absolute/,
    );
  }
});
test("POSIX file names preserve literal backslashes", async () => {
  const { connection, engines } = await load();
  const path = String.raw`/tmp/q\data.db`;
  const input = new URLSearchParams({ name: "", path });
  const { profile } = connection(input, engines[0], null, false, false);
  assert.equal(profile.name, String.raw`q\data.db`);
});

test("local profile storage only keeps reconnect settings and tolerates damaged records", async () => {
  const { storedProfiles } = await load();
  const file = {
    id: "db-file",
    name: "Scratch",
    engine: "SQLite",
    path: ":memory:",
  };
  const remote = {
    id: "db-server",
    name: "Server",
    engine: "PostgreSQL",
    provider: "PostgreSQL",
    host: "db.invalid",
    port: 5432,
    user: "demo",
    database: "example",
    ca: "",
    tls: true,
    rds: false,
  };
  const extra = {
    tables: [["private", "table"]],
    revision: 1,
    sql: "select 1",
    password: "dummy",
    url: "dummy",
    rows: [["1"]],
  };
  assert.deepEqual(storedProfiles({}), []);
  assert.deepEqual(
    storedProfiles([
      null,
      {},
      { ...file, id: "sample" },
      { ...file, path: {} },
      { ...remote, host: null },
      { ...remote, port: 80000 },
      { ...file, ...extra },
      { ...remote, ...extra },
      file,
    ]),
    [file, remote],
  );
});

test("profiles store their project and environment and drop bad values", async () => {
  const { storedProfiles, connection, engines } = await load();
  const file = {
    id: "db-p",
    name: "Scratch",
    engine: "SQLite",
    path: ":memory:",
  };
  const [kept] = storedProfiles([
    { ...file, project: " Fleetworks ", environment: "production" },
  ]);
  assert.equal(kept.project, "Fleetworks");
  assert.equal(kept.environment, "production");
  const [plain] = storedProfiles([{ ...file, project: "", environment: "qa" }]);
  assert.deepEqual(plain, file);
  const input = new URLSearchParams({
    name: "",
    path: ":memory:",
    project: "Storefront",
    environment: "local",
  });
  const { profile } = connection(input, engines[0], null, false, false);
  assert.equal(profile.project, "Storefront");
  assert.equal(profile.environment, "local");
});

test("saved profiles reopen without a stored password", async () => {
  const { savedUrl } = await load();
  assert.equal(savedUrl({ engine: "SQLite", path: "/tmp/a.db" }), "/tmp/a.db");
  const url = new URL(
    savedUrl({
      engine: "PostgreSQL",
      host: "db.example.invalid",
      port: 5432,
      user: "demo",
      database: "sample",
      tls: true,
    }),
  );
  assert.equal(url.username, "demo");
  assert.equal(url.password, "");
  assert.equal(url.searchParams.get("sslmode"), "require");
});

test("read only is off unless chosen, and older profiles load unchanged", async () => {
  const { connection, engines, storedProfiles, testConnection } = await load();
  const file = {
    id: "db-r",
    name: "Ledger",
    engine: "SQLite",
    path: process.platform === "win32" ? "C:/data/a.db" : "/tmp/a.db",
  };
  assert.deepEqual(storedProfiles([file]), [file]);
  assert.deepEqual(storedProfiles([{ ...file, readOnly: true }]), [
    { ...file, readOnly: true },
  ]);
  for (const readOnly of [false, "true", 1, null])
    assert.deepEqual(storedProfiles([{ ...file, readOnly }]), [file]);
  // An in-memory database starts empty, so read only cannot apply to it.
  const memory = { ...file, path: ":memory:" };
  assert.deepEqual(storedProfiles([{ ...memory, readOnly: true }]), [memory]);

  const input = fields();
  const make = () => connection(input, engines[1], null, false, false).profile;
  assert.equal("readOnly" in make(), false);
  input.set("readOnly", "on");
  assert.equal(make().readOnly, true);
  const sent = [];
  const call = async (op, args) => {
    sent.push([op, args.readOnly]);
    return { data: { version: "v" }, ms: 1 };
  };
  await testConnection(call, { profile: make(), url: "" });
  assert.deepEqual(sent[0], ["test", true]);
});
