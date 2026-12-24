const { test } = require("node:test");
const assert = require("node:assert/strict");
const load = () => import("../ui/safety.mjs");
const query = (sent, sql = "select 1") => ({ op: "query", sent, sql });

test("a lost transaction is always mentioned first", async () => {
  const { lossNotes } = await load();
  for (const state of ["open", "failed"])
    for (const sent of [true, false])
      assert.match(
        lossNotes(query(sent), state)[0],
        /open transaction was lost.*rolls back/,
      );
  assert.match(lossNotes(query(true), "unknown")[0], /If a transaction/);
  assert.match(lossNotes(query(true, "begin; insert"), "none")[0], /If a tran/);
  assert.doesNotMatch(lossNotes(query(true), "none").join(" "), /transaction/);
  // Not sent, so this BEGIN never opened one.
  assert.doesNotMatch(lossNotes(query(false, "begin"), "none")[0], /If a tran/);
});

test("an interrupted commit is never reported as rolled back", async () => {
  const { lossNotes } = await load();
  const end = { op: "endtransaction", sent: true, commit: true };
  for (const request of [end, query(true, "update t; COMMIT")]) {
    const [note] = lossNotes(request, "open");
    assert.match(note, /Check whether its changes were saved/);
    assert.doesNotMatch(note, /rolls back/);
  }
  const unsent = lossNotes({ ...end, sent: false }, "open");
  assert.match(unsent[0], /rolls back/);
  assert.match(unsent[1], /commit was not sent/);
});

test("the notes say whether the request may have run", async () => {
  const { lossNotes } = await load();
  assert.match(lossNotes(query(true), "none")[0], /may have completed/);
  assert.match(lossNotes(query(false), "none")[0], /not sent/);
  assert.match(lossNotes({ op: "edit", sent: true }, null)[0], /may have/);
  assert.match(lossNotes({ op: "page", sent: true }, null)[0], /stay open/);
});

test("changes are locked with a reason only when they must be", async () => {
  const { writeLock } = await load();
  assert.equal(writeLock({ environment: "production" }), "");
  assert.match(writeLock({ readOnly: true }), /read only/);
  assert.match(writeLock({ readOnly: true, lost: {} }), /Reconnect/);
});

test("only a refused sign-in asks for the password again", async () => {
  const { signInRefused } = await load();
  assert.ok(signInRefused('password authentication failed for user "a"'));
  assert.ok(signInRefused("ERROR 1045 (28000): Access denied for user"));
  assert.ok(!signInRefused("Could not reach MySQL at db:3306. timed out"));
});
