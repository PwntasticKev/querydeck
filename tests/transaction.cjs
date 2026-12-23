const { test } = require("node:test");
const assert = require("node:assert/strict");

test("unexpected states are treated as unknown and stay hidden", async () => {
  const { normalizeState, visibleState } =
    await import("../ui/transaction.mjs");
  assert.equal(normalizeState("open"), "open");
  assert.equal(normalizeState(undefined), "unknown");
  assert.equal(normalizeState("OPEN"), "unknown");
  assert.deepEqual(
    ["none", "open", "failed", "unknown", null].map(visibleState),
    [false, true, true, false, false],
  );
});

test("confirmations name the connection and the effect", async () => {
  const { endMessage, disconnectNote } = await import("../ui/transaction.mjs");
  assert.match(endMessage("Prod", true, "open"), /Commit .* Prod\?.*permanent/);
  assert.match(
    endMessage("Prod", false, "open"),
    /Roll back .* Prod\?.*discarded/,
  );
  assert.match(endMessage("Prod", true, "failed"), /rolls it back/);
  assert.equal(disconnectNote("none"), "");
  assert.match(disconnectNote("open"), /rolls back/);
});

test("quitting warns only about work a restart cannot restore", async () => {
  const { quitWarning } = await import("../ui/transaction.mjs");
  const p = (name, transaction) => ({ name, transaction });
  assert.equal(quitWarning([p("A", "none"), p("B", "unknown")], [{}]), null);
  assert.equal(
    quitWarning([p("Billing", "open")], []),
    "The transaction on Billing is still open. Quitting rolls back its pending changes.",
  );
  assert.equal(
    quitWarning([p("A", "open"), p("B", "failed")], [{ busy: true }]),
    "2 transactions are still open. Quitting rolls back their pending changes. A query is still running and will be stopped.",
  );
  assert.equal(
    quitWarning([], [{ busy: true }, { busy: true }]),
    "2 queries are still running and will be stopped.",
  );
});
