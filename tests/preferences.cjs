const { test } = require("node:test");
const assert = require("node:assert/strict");
const prefs = import("../ui/preferences.mjs");
test("existing themes survive migration and explicit system mode overrides them", async () => {
  const { readPreferences } = await prefs;
  assert.equal(readPreferences(null, "dark").theme, "dark");
  assert.equal(readPreferences({ theme: "system" }, "light").theme, "system");
  assert.equal(readPreferences({}).theme, "system");
});
test("restore custom and cleared shortcuts without accepting duplicate or reserved keys", async () => {
  const { readPreferences, defaults, validKey } = await prefs;
  for (const key of Object.values(defaults)) assert.ok(validKey(key), key);
  assert.equal(validKey("1"), false);
  assert.equal(validKey("V"), false);
  const { keys } = readPreferences({ keys: { openTab: "", closeTab: "T" } });
  assert.equal(keys.openTab, "");
  assert.equal(keys.closeTab, "T");
  assert.deepEqual(readPreferences({ keys: { closeTab: "T" } }).keys, defaults);
});
test("match modifiers exactly, including for editor commands", async () => {
  const { commandFor, defaults } = await prefs;
  assert.equal(commandFor(defaults, { ctrlKey: true, key: "Enter" }), "run");
  assert.equal(
    commandFor(defaults, { metaKey: true, shiftKey: true, key: "Enter" }),
    "current",
  );
  for (const event of [
    { key: "Enter" },
    { ctrlKey: true, key: "Enter", isComposing: true },
    { ctrlKey: true, altKey: true, key: "Enter" },
  ])
    assert.ok(!commandFor(defaults, event));
});
test("invalid saved settings cannot make the editor unreadable", async () => {
  const { readPreferences, editorDefaults } = await prefs;
  const { editor, zoom } = readPreferences({
    editor: { size: 0, leading: -1, wrap: "false", keywordCase: "bad" },
    zoom: 500,
  });
  assert.equal(zoom, 100);
  assert.deepEqual(editor, editorDefaults);
});
