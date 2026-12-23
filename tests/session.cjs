const { test } = require("node:test");
const assert = require("node:assert/strict");
const load = () => import("../ui/session.mjs");

test("only query drafts are saved, not tables or results", async () => {
  const { snapshotSession } = await load();
  const tabs = [
    {
      id: "1",
      db: "sample",
      sql: "select 1",
      title: "Query 1",
      grid: {},
      editor: {},
    },
    { id: "2", db: "sample", table: "orders", title: "orders", kind: "table" },
    {
      id: "3",
      db: "db-9",
      sql: "",
      title: "Totals",
      savedSql: "",
      pinned: true,
    },
  ];
  assert.deepEqual(snapshotSession(tabs, "2"), {
    tabs: [
      { id: "1", db: "sample", sql: "select 1", title: "Query 1" },
      {
        id: "3",
        db: "db-9",
        sql: "",
        title: "Totals",
        savedSql: "",
        pinned: true,
      },
    ],
    current: null,
  });
  assert.equal(snapshotSession(tabs, "3").current, "3");
});

test("restored tabs keep their ids and drop unknown connections", async () => {
  const { restoreSession } = await load();
  const raw = {
    tabs: [
      { id: "4", db: "sample", sql: "select 2", title: "Query 4" },
      { id: "5", db: "gone", sql: "select 3", title: "Query 5" },
      { id: "4", db: "sample", sql: "dup", title: "Query 4" },
      { id: "6", db: "db-1", sql: 7, title: "Bad" },
      { id: "7", db: "db-1", sql: "select 4", title: "Kept", pinned: "yes" },
    ],
    current: "5",
  };
  assert.deepEqual(restoreSession(raw, ["sample", "db-1"]), {
    tabs: [
      { id: "4", db: "sample", sql: "select 2", title: "Query 4" },
      { id: "7", db: "db-1", sql: "select 4", title: "Kept" },
    ],
    current: "7",
  });
  assert.deepEqual(restoreSession(null, ["sample"]), {
    tabs: [],
    current: null,
  });
  assert.deepEqual(restoreSession({ tabs: "x" }, []), {
    tabs: [],
    current: null,
  });
});

test("new tab ids start above restored ones", async () => {
  const { highestId } = await load();
  assert.equal(highestId(["3", "12", "x", "7"]), 12);
  assert.equal(highestId([]), 0);
});

test("history keeps 100 runs and closes runs cut off by quitting", async () => {
  const { snapshotHistory, restoreHistory } = await load();
  const run = (id, extra) => ({
    id,
    db: "sample",
    sql: "select " + id,
    started: 1,
    status: "Completed",
    ...extra,
  });
  assert.equal(
    snapshotHistory(Array.from({ length: 150 }, (_, i) => run(i))).length,
    100,
  );
  assert.deepEqual(
    restoreHistory([
      run(2, { status: "Running" }),
      { id: "x" },
      run(1, { pinned: true }),
    ]),
    [
      run(2, { status: "Cancelled", error: "QueryDeck closed first." }),
      run(1, { pinned: true }),
    ],
  );
  assert.deepEqual(restoreHistory("nope"), []);
});
