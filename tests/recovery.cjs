const { test } = require("node:test");
const assert = require("node:assert/strict");
const load = async () => ({
  ...(await import("../ui/recovery.mjs")),
  ...(await import("../ui/session.mjs")),
});

// localStorage in miniature, with an optional size limit.
function memory(initial = {}, limit = Infinity) {
  const map = new Map(Object.entries(initial));
  return {
    get length() {
      return map.size;
    },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => map.get(k) ?? null,
    removeItem: (k) => void map.delete(k),
    setItem(k, v) {
      const next = new Map(map).set(k, String(v));
      const size = [...next].reduce((n, [a, b]) => n + a.length + b.length, 0);
      if (size > limit) throw new Error("QuotaExceededError");
      map.set(k, String(v));
    },
    all: () => Object.fromEntries(map),
  };
}
const tab = (id, sql, extra) => ({
  id,
  db: "sample",
  sql,
  title: "T" + id,
  ...extra,
});
const session = JSON.stringify({
  tabs: [tab("1", "select 1"), tab("2", "select 2")],
  current: "2",
});
const history = JSON.stringify([
  { id: 1, db: "sample", sql: "select 9", started: 1, title: "Old" },
]);

test("the mark appears only while something is being restored", async () => {
  const r = await load();
  const empty = memory();
  r.beginRestore(empty);
  assert.equal(r.unfinishedRestore(empty), false);
  const s = memory({ session });
  r.beginRestore(s);
  assert.equal(r.unfinishedRestore(s), true);
  assert.equal(s.getItem("session"), session);
  r.finishRestore(s);
  assert.equal(r.unfinishedRestore(s), false);
});

test("setting aside keeps every byte and never replaces an earlier copy", async () => {
  const r = await load();
  const s = memory({ session, history, profiles: "[]" });
  assert.equal(r.setAside(s, 100), true);
  assert.equal(s.getItem("session"), null);
  assert.equal(s.getItem("history"), null);
  assert.equal(s.getItem("profiles"), "[]");
  assert.deepEqual(JSON.parse(s.getItem("setAside:100")), { session, history });
  s.setItem("session", session);
  assert.equal(r.setAside(s, 100), true);
  const items = r.listAside(s);
  assert.deepEqual(
    items.map((i) => i.at),
    [101, 100],
  );
  assert.deepEqual(
    r.asideText(items[1]),
    "-- T1\nselect 1\n\n-- T2\nselect 2\n\n-- Query history: Old\nselect 9",
  );
  r.dropAside(s, "profiles");
  r.dropAside(s, items[0].key);
  assert.equal(r.listAside(s).length, 1);
  assert.equal(s.getItem("profiles"), "[]");
  assert.equal(r.setAside(memory()), true);
});

test("a full store leaves the saved session as it was", async () => {
  const r = await load();
  const s = memory({ session, history }, session.length + history.length + 14);
  const before = s.all();
  assert.equal(r.setAside(s, 100), false);
  assert.deepEqual(s.all(), before);
});

test("tabs that could not be restored are set aside before being overwritten", async () => {
  const r = await load();
  const raw = {
    tabs: [
      tab("1", "select 1"),
      tab("2", "select 'gone'", { db: "removed" }),
      tab("3", "x".repeat(200_001)),
      tab("4", "  "),
      null,
    ],
    current: "2",
  };
  const s = memory({ session: JSON.stringify(raw) });
  const restored = r.restoreSession(raw, ["sample"]);
  assert.equal(r.keepUnrestored(s, restored, 5), true);
  const [kept] = r.listAside(s);
  assert.deepEqual(
    kept.tabs.map((t) => t.id),
    ["2", "3"],
  );
  assert.match(r.asideText(kept), /select 'gone'/);
  // The next launch finds nothing new to set aside.
  assert.equal(
    r.keepUnrestored(
      s,
      r.restoreSession(JSON.parse(s.getItem("session")), ["sample"]),
      6,
    ),
    false,
  );
  assert.equal(r.listAside(s).length, 1);
});

test("a fully restored or empty session sets nothing aside", async () => {
  const r = await load();
  for (const raw of [session, '{"tabs":[],"current":null}', "null", "", null]) {
    const s = memory(raw === null ? {} : { session: raw });
    const before = s.all();
    let value = null;
    try {
      value = JSON.parse(raw);
    } catch {}
    assert.equal(
      r.keepUnrestored(s, r.restoreSession(value, ["sample"])),
      false,
    );
    assert.deepEqual(s.all(), before);
  }
});

test("unreadable saved data is kept as it is", async () => {
  const r = await load();
  const broken = session.slice(0, -9);
  const s = memory({ session: broken, history: "[{" });
  assert.equal(r.keepUnrestored(s, { tabs: [], current: null }, 7), true);
  const [kept] = r.listAside(s);
  assert.deepEqual(kept.raws, [broken, "[{"]);
  assert.equal(r.asideText(kept), broken + "\n\n[{");
  assert.equal(s.getItem("history"), null);
});
