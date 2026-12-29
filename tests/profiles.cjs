const { test } = require("node:test");
const assert = require("node:assert/strict");
const load = () => import("../ui/profiles.mjs");

const server = Object.freeze({
  id: "db-1",
  name: "Orders",
  engine: "PostgreSQL",
  provider: "PostgreSQL",
  host: "db.example.invalid",
  port: 5432,
  user: "demo",
  database: "orders",
  tls: true,
  ca: "",
  rds: false,
});
const file = Object.freeze({
  id: "db-2",
  name: "Local",
  engine: "SQLite",
  provider: "SQLite",
  path: "/tmp/local.sqlite",
});
const sample = Object.freeze({ id: "sample", engine: "SQLite", name: "Demo" });
const list = Object.freeze([server, file, sample]);
const ids = (...values) => {
  const queue = [...values];
  return () => queue.shift();
};

test("duplicate adds a disconnected copy with a fresh id after the original", async () => {
  const { duplicateProfile } = await load();
  const connected = { ...server, tables: [["orders", "table"]], revision: 3 };
  const next = duplicateProfile([connected, file], connected, ids("db-9"));
  assert.equal(next.length, 3);
  assert.equal(next[0], connected);
  assert.equal(next[2], file);
  const copy = next[1];
  assert.equal(copy.id, "db-9");
  assert.equal(copy.name, "Orders copy");
  assert.equal(copy.tables, undefined);
  assert.equal(copy.revision, undefined);
  assert.equal(copy.host, server.host);
  assert.equal(copy.database, server.database);
});

test("duplicate never reuses an existing id or name", async () => {
  const { duplicateProfile } = await load();
  const taken = [server, { ...file, id: "db-3", name: "Orders copy" }];
  const next = duplicateProfile(taken, server, ids("db-1", "db-3", "db-4"));
  const copy = next[1];
  assert.equal(copy.id, "db-4");
  assert.equal(copy.name, "Orders copy 2");
  assert.equal(new Set(next.map((p) => p.id)).size, next.length);
});

test("duplicate drops credentials and live session fields", async () => {
  const { duplicateProfile } = await load();
  const leaky = {
    ...server,
    password: "dummy",
    url: "postgresql://x",
    busy: 1,
  };
  const [, copy] = duplicateProfile([leaky], leaky, ids("db-5"));
  for (const key of ["password", "url", "busy", "tables"])
    assert.equal(key in copy, false, key);
});

test("duplicate leaves the input list and profile unchanged", async () => {
  const { duplicateProfile } = await load();
  const before = JSON.stringify(list);
  duplicateProfile(list, server, ids("db-6"));
  assert.equal(JSON.stringify(list), before);
});

test("the built-in sample and unknown profiles cannot be duplicated", async () => {
  const { duplicateProfile } = await load();
  assert.throws(() => duplicateProfile(list, sample, ids("db-7")), /sample/i);
  assert.throws(
    () => duplicateProfile([file], server, ids("db-8")),
    /no longer saved/i,
  );
});

test("edit replaces a disconnected profile in place and keeps its id", async () => {
  const { editProfile } = await load();
  const edited = { ...server, id: "db-1", name: "Orders replica", port: 6432 };
  const next = editProfile(list, edited);
  assert.equal(next.length, list.length);
  assert.deepEqual(next[0], { ...server, name: "Orders replica", port: 6432 });
  assert.equal(next[1], file);
  assert.equal(next[2], sample);
});

test("editing an open profile drops its session, and a crashed one waits", async () => {
  const { editProfile, canEdit } = await load();
  const connected = { ...server, tables: [], scope: "public" };
  assert.equal(canEdit(connected), true);
  assert.deepEqual(editProfile([connected], { ...server, name: "X" }), [
    { ...server, name: "X" },
  ]);
  const crashed = { ...server, retired: true };
  assert.equal(canEdit(crashed), false);
  assert.equal(canEdit(server), true);
  assert.equal(canEdit(sample), false);
  assert.throws(
    () => editProfile([crashed], { ...server, name: "X" }),
    /reconnect/i,
  );
});

test("edit refuses missing, sample and invalid profiles", async () => {
  const { editProfile } = await load();
  assert.throws(() => editProfile([file], server), /no longer saved/i);
  assert.throws(() => editProfile(list, { ...sample, name: "X" }), /sample/i);
  assert.throws(() => editProfile(list, { ...server, port: 0 }), /not valid/i);
});

test("edit keeps only stored fields, never credentials", async () => {
  const { editProfile } = await load();
  const [saved] = editProfile(list, {
    ...server,
    password: "dummy",
    url: "postgresql://x",
    tables: [],
  });
  for (const key of ["password", "url", "tables"])
    assert.equal(key in saved, false, key);
});
