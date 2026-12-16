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
