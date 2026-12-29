// Browser journey for crash containment: one failing area leaves the rest of
// the window working, drafts survive, a session that crashes the app cannot
// lock you out, a crashed connection offers Reconnect, and nothing private
// reaches Copy details or the diagnostics view. Runs the production bundle
// against the real Rust bridge with networking disabled. Faults come from
// this page only: browser calls and replies that throw while one is set.
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");

const db = spawn(require("./fixture-path.cjs"), [], {
  stdio: ["pipe", "pipe", "inherit"],
});
let current;
require("readline")
  .createInterface({ input: db.stdout })
  .on("line", (raw) =>
    current
      ?.evaluate((v) => window.deliver(v), JSON.parse(raw))
      .catch(console.error),
  );

const SECRET = "hunter2-payroll";
const scratch = {
  id: "db-scratch",
  engine: "SQLite",
  name: "Scratch",
  path: ":memory:",
};
const draft = (id, dbId, sql) => ({ id, db: dbId, sql, title: "Query " + id });
const shots = process.env.SHOTS;
const mod = process.platform === "darwin" ? "Meta" : "Control";

// Runs in the page before the app.
function sabotage({ seed, secret }) {
  if (!localStorage.getItem("seeded")) {
    localStorage.setItem("seeded", "1");
    for (const [key, value] of Object.entries(seed))
      localStorage.setItem(key, JSON.stringify(value));
  }
  window.fault = null;
  window.replace = {};
  const fail = () => {
    throw new TypeError(`Cannot read properties of undefined (${secret})`);
  };
  const guard = (owner, key, name, when = () => true) => {
    const original = owner[key];
    owner[key] = function (...args) {
      if (window.fault === name && when(...args)) fail();
      return original.apply(this, args);
    };
  };
  guard(HTMLDialogElement.prototype, "showModal", "dialog");
  guard(ResizeObserver.prototype, "observe", "tabs", (node) =>
    node.matches(".strip"),
  );
  guard(MutationObserver.prototype, "observe", "editor");
  // Only the app itself searches the list of tabs, which hold editor refs.
  const find = Array.prototype.find;
  Array.prototype.find = function (...args) {
    const tabs = this[0] && typeof this[0] === "object" && "editor" in this[0];
    if (
      tabs &&
      (window.fault === "app" || this.some((t) => /CRASH/.test(t.sql)))
    )
      fail();
    return find.apply(this, args);
  };
  // Only the sidebar groups relations into tables and views. Completion reads
  // the same catalog, so a bad row there would reach the editor as well.
  guard(Object, "freeze", "sidebar", (v) => v && "count" in v && "view" in v);
  // A row with one cell that throws while the named fault is set.
  const trap = (row, i, name) =>
    Object.defineProperty([...row], i, {
      enumerable: true,
      get: () => (window.fault === name ? fail() : row[i]),
    });
  const ops = new Map();
  window.ipc = {
    postMessage(raw) {
      const { id, op } = JSON.parse(raw);
      ops.set(id, op);
      window.bridge(raw);
    },
  };
  window.deliver = (reply) => {
    const op = ops.get(reply.id);
    const change = window.replace[op];
    delete window.replace[op];
    if (change) reply = { ...reply, ...change };
    const rows = reply.data?.rows;
    if (rows && op === "query")
      reply.data.rows = rows.map((r) => trap(r, 0, "results"));
    window.receive(reply);
  };
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: async (text) => void (window.copied = text) },
  });
}

async function launch(browser, seed) {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    colorScheme: "light",
  });
  page.setDefaultTimeout(5000);
  await page.context().setOffline(true);
  await page.route("**/*", (route) => route.abort());
  await page.route("https://strata.test/**", (route) => {
    const file = new URL(route.request().url()).pathname;
    if (!["/", "/app.js", "/app.css"].includes(file)) return route.abort();
    return route.fulfill({
      path: file === "/" ? "ui/index.html" : "dist" + file,
    });
  });
  await page.exposeFunction("bridge", (raw) => db.stdin.write(raw + "\n"));
  await page.addInitScript(sabotage, { seed, secret: SECRET });
  current = page;
  await page.goto("https://strata.test/");
  return page;
}

function tools(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  return {
    button,
    editor: page.locator(".editor .cm-content"),
    fault: (name) => page.evaluate((name) => void (window.fault = name), name),
    replace: (op, change) =>
      page.evaluate(
        ([op, change]) => void (window.replace[op] = change),
        [op, change],
      ),
    stored: (key) =>
      page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key),
    snap: (name) => shots && page.screenshot({ path: `${shots}/${name}.png` }),
    async copied(name) {
      await page.evaluate(() => void (window.copied = null));
      await button(name).click();
      await page.waitForFunction(() => window.copied !== null);
      return page.evaluate(() => window.copied);
    },
  };
}
const crash = {
  data: undefined,
  error: "QueryDeck hit an internal error and closed this connection.",
  retired: true,
  crashed: "bridge.rs:42",
};

async function areas(browser) {
  const page = await launch(browser, { profiles: [scratch] });
  const { button, editor, fault, replace, stored, snap, copied } = tools(page);
  const clean = (text) => {
    assert.ok(!text.includes(SECRET), text);
    assert.ok(!/select|customers|Storefront/i.test(text), text);
    return text;
  };
  await page.getByRole("cell", { name: "1", exact: true }).first().waitFor();

  // Results: the editor and sidebar stay, and running again recovers.
  await editor.fill(`select '${SECRET}' as word`);
  await fault("results");
  await page.keyboard.press(mod + "+Enter");
  await page.getByText("The results could not be shown").waitFor();
  assert.match(await editor.innerText(), /as word/);
  await button("orders").waitFor();
  await snap("results");
  const details = clean(await copied("Copy details"));
  assert.match(details, /^QueryDeck \d+\.\d+\.\d+\nSystem: (macOS|Windows)\n/);
  assert.match(
    details,
    /Results: Used a missing value \(TypeError\) at app\.js/,
  );
  await button("Try again").click();
  await page.getByText("The results could not be shown").waitFor();
  await fault(null);
  await button("Try again").click();
  await page.getByRole("cell", { name: SECRET, exact: true }).waitFor();

  // Editor: the draft stays in the tab, in storage and on offer to copy.
  const sql = `select '${SECRET}' -- unsaved`;
  await editor.fill(sql);
  await button("New query").first().click();
  await editor.fill("select 2");
  await fault("editor");
  await button("Query 1").click();
  await page.getByText("The SQL editor stopped working").waitFor();
  await snap("editor");
  assert.equal(await copied("Copy SQL"), sql);
  clean(await copied("Copy details"));
  await page.waitForFunction(
    (sql) =>
      JSON.parse(localStorage.getItem("session")).tabs.some(
        (t) => t.sql === sql,
      ),
    sql,
  );
  await fault(null);
  await button("Try again").click();
  assert.equal(await editor.innerText(), sql);
  // The rebuilt editor is a working one.
  await editor.click();
  await page.keyboard.press("End");
  await page.keyboard.type("!");
  assert.equal(await editor.innerText(), sql + "!");

  // Sidebar and tab bar.
  await fault("sidebar");
  await page.locator('[data-id="sample"] > button').click({ button: "right" });
  await page.locator("dialog").getByText("Refresh schema").click();
  await page.getByText("The sidebar stopped working").waitFor();
  assert.equal(await editor.innerText(), sql + "!");
  await snap("sidebar");
  await fault(null);
  await button("Try again").click();
  await button("orders").waitFor();
  await fault("tabs");
  await page.keyboard.press(mod + "+t");
  await page.getByText("The tab bar stopped working").waitFor();
  await editor.fill("select 3");
  await snap("tabs");
  await fault(null);
  await button("Try again").click();
  await button("Query 1").click();
  assert.equal(await editor.innerText(), sql + "!");

  // A dialog closes on its own, and the next one opens normally.
  await fault("dialog");
  await button("Settings").click();
  await page.getByText("This window stopped working").waitFor();
  await snap("dialog");
  await fault(null);
  await button("Close").click();
  await page.locator("dialog").waitFor({ state: "detached" });
  assert.equal(await editor.innerText(), sql + "!");

  // A crash while loading a table closes that connection and offers Reconnect.
  await button("Scratch").click();
  await page
    .locator('[data-id="db-scratch"] > [aria-current="true"]')
    .waitFor();
  await editor.fill("create table notes(id integer)");
  await page.keyboard.press(mod + "+Enter");
  await page.locator("dialog .primary").click();
  await button("notes").waitFor();
  await replace("page", crash);
  await button("notes").click();
  const dialog = page.locator("dialog");
  await dialog.getByText("hit an internal error").waitFor();
  await snap("connection");
  await dialog.getByRole("button", { name: "Reconnect" }).click();
  await dialog.waitFor({ state: "detached" });
  await page.waitForFunction(
    () =>
      !document
        .querySelector(".editor .tools")
        ?.innerText.includes("Reconnect"),
  );
  await editor.fill("select 5 as alive");
  await page.keyboard.press(mod + "+Enter");
  await page.getByRole("cell", { name: "5", exact: true }).waitFor();

  // The same in a query keeps the draft, for the sample as well.
  await button("Query 1").click();
  await replace("query", crash);
  await editor.fill("select 6 as again");
  await page.keyboard.press(mod + "+Enter");
  await page.locator(".query-error").getByText("internal error").waitFor();
  assert.equal(await editor.innerText(), "select 6 as again");
  await page
    .locator(".editor")
    .getByRole("button", { name: "Reconnect" })
    .click();
  await button("orders").waitFor();
  assert.equal(await editor.innerText(), "select 6 as again");
  await replace("query", { ms: 4321 });
  await editor.click();
  await page.keyboard.press(mod + "+Enter");
  await page.getByRole("cell", { name: "6", exact: true }).waitFor();

  // A crashed export is reported once, by the message that offers Reconnect.
  await replace("exportquery", crash);
  await button("Export data").click();
  await button("Export full result").click();
  await dialog.getByText("internal error while exporting").waitFor();
  await dialog.getByText("No file was changed").waitFor();
  assert.equal(await dialog.count(), 1);
  assert.equal(await page.locator(".export-status").count(), 0);
  await dialog.getByRole("button", { name: "Reconnect" }).click();
  await dialog.waitFor({ state: "detached" });
  await button("orders").waitFor();
  assert.equal(await editor.innerText(), "select 6 as again");

  // The command palette is contained like the other dialogs.
  await fault("dialog");
  await page.keyboard.press(mod + "+k");
  await page.getByText("This window stopped working").waitFor();
  await fault(null);
  await button("Close").click();
  await dialog.waitFor({ state: "detached" });
  assert.equal(await editor.innerText(), "select 6 as again");

  await button("Settings").click();
  await button("About").click();
  await page.getByRole("list", { name: "Recent internal errors" }).waitFor();
  await page.getByText("4.32 s").waitFor();
  await snap("about");
  const diagnostics = clean(
    (await copied("Copy diagnostics")).replaceAll("SQL editor", "Editor"),
  );
  for (const line of [
    /Database engine: SQLite/,
    /Results: Used a missing value/,
    /Editor: Used a missing value/,
    /Sidebar: /,
    /Tab bar: /,
    /Dialog: /,
    /Connection: Stopped during page at bridge\.rs:42/,
    /Connection: Stopped during query at bridge\.rs:42/,
    /Connection: Stopped during exportquery at bridge\.rs:42/,
    /query: 4\.32 s, completed/,
  ])
    assert.match(diagnostics, line);
  assert.equal((await stored("session")).tabs.length > 1, true);
  if (shots) {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.waitForTimeout(300);
    await snap("about-dark");
  }
  await page.close();
}

async function wholeApp(browser) {
  const page = await launch(browser, {
    session: { tabs: [draft("3", "sample", "select 3")], current: "3" },
  });
  const { button, editor, fault, stored, snap, copied } = tools(page);
  await editor.waitFor();
  await editor.fill("select 'typed since launch'");
  await page.waitForFunction(() =>
    localStorage.getItem("session").includes("typed since launch"),
  );
  const before = await stored("session");
  await fault("app");
  await page.keyboard.press(mod + "+t");
  await page.getByText("QueryDeck ran into a problem").waitFor();
  await snap("app");
  assert.deepEqual(await stored("session"), before);
  assert.ok(!(await copied("Copy details")).includes(SECRET));
  await fault(null);
  await button("Try again").click();
  await editor.getByText("typed since launch").waitFor();
  await page.waitForFunction(() => !localStorage.getItem("restoring"));
  await page.close();
}

// Draft saves are held back for up to a second. One still waiting when the
// window fails goes with the tabs set aside, and never lands after them.
async function delayedSave(browser) {
  const page = await launch(browser, {
    session: { tabs: [draft("3", "sample", "select 3")], current: "3" },
  });
  const { button, editor, fault, stored, copied } = tools(page);
  await editor.click();
  await page.waitForFunction(() => !localStorage.getItem("restoring"));
  await page.keyboard.press("End");
  // The first key is written at once and starts the wait for the others.
  await page.keyboard.type("0 as last_words");
  await fault("app");
  await page.keyboard.press(mod + "+t");
  await page.getByText("QueryDeck ran into a problem").waitFor();
  await fault(null);
  await button("Start without restoring").click();
  await editor.getByText("from customers").waitFor();
  await page.waitForTimeout(1500);
  assert.doesNotMatch(JSON.stringify(await stored("session")), /last_words/);
  await button("Settings").click();
  await button("About").click();
  assert.equal(await copied("Copy SQL"), "-- Query 3\nselect 30 as last_words");
  await page.close();
}

async function crashLoop(browser) {
  const session = {
    tabs: [draft("3", "sample", "select 3"), draft("4", "sample", "-- CRASH")],
    current: "4",
  };
  const page = await launch(browser, { session });
  const { button, editor, stored, snap, copied } = tools(page);
  await page.getByText("QueryDeck ran into a problem").waitFor();
  assert.deepEqual(await stored("session"), session);

  // The next launch asks first instead of crashing again.
  await page.reload();
  await page.getByText("did not finish opening last time").waitFor();
  await snap("unfinished");
  assert.deepEqual(await stored("session"), session);
  await button("Restore my tabs").click();
  await page.getByText("QueryDeck ran into a problem").waitFor();
  assert.deepEqual(await stored("session"), session);

  await button("Start without restoring").click();
  await editor.getByText("from customers").waitFor();
  await button("Settings").click();
  await button("About").click();
  await page.getByText("2 query tabs").waitFor();
  await snap("set-aside");
  const sql = await copied("Copy SQL");
  assert.match(sql, /select 3/);
  assert.match(sql, /-- CRASH/);

  // Later launches are ordinary ones, and the copy stays until deleted.
  await page.reload();
  await editor.getByText("from customers").waitFor();
  await button("Settings").click();
  await button("About").click();
  await button("Delete").click();
  await page.getByText("2 query tabs").waitFor();
  await button("Delete for good").click();
  await page.getByText("2 query tabs").waitFor({ state: "detached" });
  await page.close();
}

async function lostTabs(browser) {
  const page = await launch(browser, {
    session: {
      tabs: [
        draft("3", "sample", "select 3"),
        draft("4", "db-gone", "select 4"),
      ],
      current: "3",
    },
  });
  const { button, copied } = tools(page);
  await page.getByText("Some saved work could not be restored").waitFor();
  await page.keyboard.press("Escape");
  await button("Settings").click();
  await button("About").click();
  await page.getByText("1 query tab", { exact: true }).waitFor();
  assert.equal(await copied("Copy SQL"), "-- Query 4\nselect 4");
  await page.close();
}

async function main() {
  const browser = await chromium.launch({
    channel: process.platform === "win32" ? "msedge" : "chrome",
  });
  try {
    for (const journey of [areas, wholeApp, delayedSave, crashLoop, lostTabs]) {
      await journey(browser);
      console.log(journey.name + " passed");
    }
  } finally {
    await browser.close();
  }
}
main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.stdin.end());
