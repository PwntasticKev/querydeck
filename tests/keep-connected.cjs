const { test } = require("node:test");
const assert = require("node:assert/strict");
const load = () => import("../ui/keepConnected.mjs");
const saved = { id: "db-1", engine: "MySQL" };

test("retries slow down and never stop", async () => {
  const { retryDelay } = await load();
  const waits = [1, 2, 3, 4, 5, 6, 50].map(retryDelay);
  assert.deepEqual(
    waits,
    [...waits].sort((a, b) => a - b),
  );
  assert.equal(waits[0], 3000);
  assert.equal(waits.at(-1), 300000);
});

test("only problems that can clear up by themselves are retried", async () => {
  const { troubleKind } = await load();
  assert.equal(
    troubleKind(
      "MySqlError { ERROR 1045 (28000): Access denied for user 'a'@'b' (using password: NO) }",
    ),
    "password",
  );
  assert.equal(troubleKind("Enter the SSH password."), "password");
  assert.equal(troubleKind("Unknown SSH host key. Compare it."), "trust");
  assert.equal(
    troubleKind("The SSH host key does not match the trusted key."),
    "trust",
  );
  assert.equal(troubleKind("Connection refused (os error 61)"), "wait");
});

test("connections that are open, crashed or lost a transaction are left alone", async () => {
  const { wantsConnection } = await load();
  assert.equal(wantsConnection(saved), true);
  assert.equal(wantsConnection({ ...saved, id: "sample" }), false);
  assert.equal(wantsConnection({ ...saved, tables: [] }), false);
  assert.equal(wantsConnection({ ...saved, retired: true }), false);
  const lost = (transaction) => ({
    ...saved,
    retired: true,
    lost: { transaction },
  });
  assert.equal(wantsConnection(lost("none")), true);
  assert.equal(wantsConnection(lost("unknown")), true);
  assert.equal(wantsConnection(lost("open")), false);
  assert.equal(wantsConnection(lost("failed")), false);
  // Some servers cannot report the state, so go by what the user ran.
  const { markLost } = await import("../ui/safety.mjs");
  const live = { ...saved, tables: [], transaction: "unknown" };
  const ping = { op: "ping", sent: false, message: "gone" };
  const script = { op: "query", sent: true, sql: "begin; update t set a = 1" };
  assert.equal(wantsConnection(markLost(live, ping)), true);
  assert.equal(
    wantsConnection(markLost({ ...live, began: true }, ping)),
    false,
  );
  assert.equal(wantsConnection(markLost(live, script)), false);
  assert.equal(
    wantsConnection(markLost(live, { ...script, sent: false })),
    true,
  );
});

test("the last word in a script decides whether a transaction is open", async () => {
  const { leavesOpen } = await import("../ui/transaction.mjs");
  for (const sql of [
    "begin",
    "START  TRANSACTION; update t set a = 1",
    "commit; begin",
    "set autocommit = 0",
    "begin; rollback to savepoint a",
    "/* first */ begin",
  ])
    assert.equal(leavesOpen(sql), true, sql);
  for (const sql of ["begin; commit", "rollback", "end", "set autocommit=1"])
    assert.equal(leavesOpen(sql, true), false, sql);
  assert.equal(leavesOpen("select 'x'", true), true);
  assert.equal(leavesOpen("select 'x'"), false);
});

test("only what the user has to know outlives a reconnect", async () => {
  const { lastingNotes } = await load();
  assert.deepEqual(lastingNotes(undefined), []);
  assert.deepEqual(lastingNotes({ notes: ["Drafts stay."] }), []);
  assert.deepEqual(
    lastingNotes({ asked: true, notes: ["Not sent.", "Drafts stay."] }),
    ["Not sent."],
  );
});

test("profiles say whether a password is saved and never hold one", async () => {
  const { storedProfiles } = await import("../ui/engines.mjs");
  const { duplicateProfile, mergeProfiles } =
    await import("../ui/profiles.mjs");
  const server = {
    id: "db-1",
    name: "Orders",
    engine: "MySQL",
    host: "db.invalid",
    port: 3306,
    user: "demo",
    database: "orders",
    savedLogin: true,
    password: "secret",
  };
  const [kept] = storedProfiles([server]);
  assert.equal(kept.savedLogin, true);
  assert.ok(!JSON.stringify(kept).includes("secret"));
  assert.equal(
    "savedLogin" in storedProfiles([{ ...server, savedLogin: "yes" }])[0],
    false,
  );
  // A copy has its own id, so the saved password is not its own.
  const copied = duplicateProfile([kept], kept, () => "db-2");
  assert.equal(copied[1].savedLogin, undefined);
  const other = { ...server, id: "db-3" };
  const merged = mergeProfiles(
    [{ ...kept, savedLogin: undefined }],
    [server, other],
  );
  assert.deepEqual(
    merged.map((p) => [p.id, p.savedLogin]),
    [
      ["db-1", true],
      ["db-3", true],
    ],
  );
});
