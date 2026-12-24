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

test("standard chords step through tabs and wrap at the ends", async () => {
  const { tabStep, neighbor } = await prefs;
  const key = (props) => ({
    isComposing: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    key: "",
    code: "",
    ...props,
  });
  assert.equal(tabStep(key({ ctrlKey: true, key: "Tab" }), true), 1);
  assert.equal(
    tabStep(key({ ctrlKey: true, shiftKey: true, key: "Tab" }), false),
    -1,
  );
  assert.equal(tabStep(key({ ctrlKey: true, key: "PageDown" }), false), 1);
  assert.equal(tabStep(key({ ctrlKey: true, key: "PageUp" }), true), -1);
  assert.equal(
    tabStep(
      key({ metaKey: true, shiftKey: true, key: "}", code: "BracketRight" }),
      true,
    ),
    1,
  );
  assert.equal(
    tabStep(
      key({ metaKey: true, shiftKey: true, key: "{", code: "BracketLeft" }),
      true,
    ),
    -1,
  );
  // Not on Windows, where Ctrl+Shift+[ folds code; and never with Alt.
  assert.equal(
    tabStep(
      key({ metaKey: true, shiftKey: true, code: "BracketRight" }),
      false,
    ),
    0,
  );
  assert.equal(
    tabStep(key({ ctrlKey: true, altKey: true, key: "Tab" }), true),
    0,
  );
  assert.equal(tabStep(key({ metaKey: true, key: "Tab" }), true), 0);
  const tabs = ["a", "b", "c"];
  assert.equal(neighbor(tabs, "a", 1), "b");
  assert.equal(neighbor(tabs, "c", 1), "a");
  assert.equal(neighbor(tabs, "a", -1), "c");
  assert.equal(neighbor(tabs, undefined, 1), "b");
  assert.equal(neighbor([], "a", 1), undefined);
});

test("a new default shortcut never displaces a key someone already chose", async () => {
  const { readPreferences, defaults } = await prefs;
  assert.equal(defaults.palette, "K");
  const { palette, ...older } = defaults;
  assert.equal(readPreferences({ keys: older }).keys.palette, "K");
  const mine = { ...older, history: "K" };
  assert.deepEqual(readPreferences({ keys: mine }).keys, {
    ...mine,
    palette: "",
  });
  // Clearing the palette shortcut sticks.
  assert.equal(
    readPreferences({ keys: { ...older, palette: "" } }).keys.palette,
    "",
  );
});
