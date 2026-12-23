// Browser journeys for transaction state, grid copy, the value viewer,
// structure details and the schema switcher. Runs the production bundle
// against the real Rust bridge with networking disabled.
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");
const fs = require("node:fs");

const nativeWindows = process.platform === "win32";
const mod = nativeWindows ? "Control" : "Meta";
const db = spawn(require("./fixture-path.cjs"), [], {
  stdio: ["pipe", "pipe", "inherit"],
});
// Replies go to the most recently launched page. Pages run one at a time.
const replies = [];
require("readline")
  .createInterface({ input: db.stdout })
  .on("line", (raw) =>
    replies
      .at(-1)
      ?.evaluate((v) => window.receive(v), JSON.parse(raw))
      .catch(console.error),
  );

async function launch(browser, options) {
  const page = await browser.newPage(options);
  page.setDefaultTimeout(5000);
  const errors = [];
  const operations = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.context().setOffline(true);
  await page.route("**/*", (route) => route.abort());
  await page.route("https://strata.test/**", (route) => {
    const file = new URL(route.request().url()).pathname;
    if (!["/", "/app.js", "/app.css"].includes(file)) return route.abort();
    return route.fulfill({
      path: file === "/" ? "ui/index.html" : "dist" + file,
    });
  });
  await page.exposeFunction("bridge", (raw) => {
    const message = JSON.parse(raw);
    operations.push(message.op);
    // Answers to the native quit prompt; the window handles these.
    if (["quit", "stay"].includes(message.op)) return;
    const memory = message.op === "open" && message.url === ":memory:";
    if (["open", "test"].includes(message.op) && !memory)
      return page.evaluate(
        (id) => window.receive({ id, error: "Blocked in this test" }),
        message.id,
      );
    db.stdin.write(raw + "\n");
  });
  replies.push(page);
  await page.addInitScript(() => {
    window.ipc = { postMessage: window.bridge };
    window.copied = [];
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: async (text) => window.copied.push(text) },
    });
  });
  await page.goto("https://strata.test/");
  await page.getByText("Olivia Bennett", { exact: true }).waitFor();
  return { page, errors, operations };
}

function helpers(page) {
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const editor = page.locator(".cm-content");
  async function runSql(sql, review = true) {
    await editor.fill(sql);
    await page.keyboard.press(mod + "+Enter");
    if (review) await btn("Run SQL").click();
  }
  const snap = async (name) => {
    await page.mouse.move(1, 1);
    await page.screenshot({
      animations: "disabled",
      path: "screenshots/" + name + ".png",
    });
  };
  return { btn, editor, runSql, snap };
}

async function transactions(page, operations) {
  const { btn, runSql, snap } = helpers(page);
  const state = page.locator(".transaction");
  assert.equal(await state.count(), 0);
  await runSql(
    "begin; insert into customers (name, email, city, status, orders, joined_at) values ('Pending Person', 'p@example.test', 'Salem', 'active', 0, '2025-01-01')",
  );
  await state.getByText("Transaction open").waitFor();
  await snap("transaction-open-light");
  // Quitting with an open transaction asks first; Cancel keeps the app open.
  await page.evaluate(() => window.requestQuit());
  const quit = page.locator("dialog").filter({ hasText: "still open" });
  await quit.getByText(/rolls back its pending changes/).waitFor();
  await snap("quit-open-transaction-light");
  await quit.getByRole("button", { name: "Cancel" }).click();
  await quit.waitFor({ state: "detached" });
  assert.equal(operations.at(-1), "stay");
  await page.evaluate(() => window.requestQuit());
  await quit.getByRole("button", { name: "Quit" }).last().click();
  assert.equal(operations.at(-1), "quit");
  await state.getByRole("button", { name: "Roll back" }).click();
  await page.getByText(/Pending changes from every tab/).waitFor();
  await btn("Roll back").last().click();
  await state.waitFor({ state: "detached" });
  await runSql(
    "select count(*) as n from customers where name = 'Pending Person'",
    false,
  );
  await page.locator("tbody td").getByText("0", { exact: true }).waitFor();
  // With nothing at risk, quitting answers at once without a prompt.
  await page.evaluate(() => window.requestQuit());
  assert.equal(operations.at(-1), "quit");
  assert.equal(await page.locator("dialog[open]").count(), 0);

  await runSql(
    "begin; update customers set city = 'Committed City' where id = 1",
  );
  await state.getByRole("button", { name: "Commit" }).click();
  await btn("Commit").last().click();
  await state.waitFor({ state: "detached" });
  await runSql("select city from customers where id = 1", false);
  await page.getByText("Committed City", { exact: true }).waitFor();
  console.log("Transaction state, commit and rollback passed");
}

// Tab enters the grid once and leaves it on the next press; the arrows move
// between cells. Ctrl+Tab steps through the open tabs and wraps.
async function keyboard(page) {
  const { runSql } = helpers(page);
  await runSql("select id, name from customers order by id limit 200", false);
  await page.locator("tbody").getByText("Olivia Bennett").waitFor();
  const stops = () => page.locator('.grid tbody [tabindex="0"]').count();
  assert.equal(await stops(), 1);
  const where = () =>
    page.evaluate(() => {
      const a = document.activeElement;
      const td = a.closest("tbody td");
      return td
        ? "cell " + td.parentElement.sectionRowIndex + "," + td.cellIndex
        : a.getAttribute("aria-label") || a.tagName;
    });
  // From the last column header, the next stop is the grid itself.
  await page.locator(".grid thead th button").last().focus();
  await page.keyboard.press("Tab");
  assert.equal(await where(), "cell 0,0");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  assert.equal(await where(), "cell 2,1");
  assert.equal(await stops(), 1);
  await page.keyboard.press("Tab");
  assert.ok(!(await where()).startsWith("cell"), "Tab must leave the grid");
  await page.keyboard.press("Shift+Tab");
  assert.equal(await where(), "cell 2,1", "Shift+Tab returns to the same cell");

  const titles = await page
    .locator(".tabs .strip button[aria-pressed]")
    .evaluateAll((tabs) => tabs.map((t) => t.getAttribute("aria-label")));
  const current = () =>
    page
      .locator('.tabs .strip button[aria-pressed="true"]')
      .getAttribute("aria-label");
  await page.keyboard.press("Meta+t");
  const added = await current();
  const all = [...titles, added];
  await page.keyboard.press("Control+Tab");
  assert.equal(await current(), all[0], "Ctrl+Tab wraps to the first tab");
  await page.keyboard.press("Control+Shift+Tab");
  assert.equal(await current(), added);
  await page.keyboard.press("Control+PageUp");
  assert.equal(await current(), all.at(-2));
  await page.keyboard.press("Meta+Shift+BracketRight");
  assert.equal(await current(), added);
  await page.keyboard.press("Meta+w");
  console.log("Grid Tab stop and tab switching keys passed");
}

async function copying(page) {
  const { btn, runSql, snap } = helpers(page);
  const copied = () => page.evaluate(() => window.copied.at(-1));
  await runSql(
    "select id, name, email from customers order by id limit 3",
    false,
  );
  const cell = page
    .locator("tbody td")
    .getByText("Olivia Bennett", { exact: true });
  await cell.click({ button: "right" });
  await snap("cell-menu-light");
  await btn("Copy value").click();
  await page.getByRole("status").getByText("Copied value").waitFor();
  assert.equal(await copied(), "Olivia Bennett");
  await cell.click({ button: "right" });
  await btn("Copy row as SQL INSERT").click();
  assert.equal(
    await copied(),
    `INSERT INTO "main"."customers" ("id", "name", "email") VALUES ('1', 'Olivia Bennett', 'olivia.b@example.com');`,
  );
  await btn("Copy rows").click();
  await btn("As JSON").click();
  const json = JSON.parse(await copied());
  assert.equal(json.length, 3);
  assert.deepEqual(json[0], {
    id: "1",
    name: "Olivia Bennett",
    email: "olivia.b@example.com",
  });
  await btn("Copy rows").click();
  await btn("As TSV").click();
  assert.match(await copied(), /^id\tname\temail\n1\tOlivia Bennett\t/);

  await runSql(
    `select '{"customer":{"id":1,"tags":["vip",null]}}' as payload, null as missing`,
    false,
  );
  await page.locator("tbody td").first().waitFor();
  await page.locator("tbody td").nth(1).click({ button: "right" });
  await btn("View value").click();
  const viewer = page.getByLabel("Value of payload");
  await viewer.waitFor();
  assert.match(await viewer.innerText(), /"tags": \[\n\s+"vip",\n\s+null/);
  await snap("value-viewer-light");
  await page.getByLabel("Format JSON").uncheck();
  assert.equal(
    await viewer.innerText(),
    '{"customer":{"id":1,"tags":["vip",null]}}',
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Copy", exact: true })
    .click();
  assert.equal(await copied(), '{"customer":{"id":1,"tags":["vip",null]}}');
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Close", exact: true })
    .first()
    .click();
  await page.locator("tbody td").nth(2).click({ button: "right" });
  assert.ok(await btn("Copy value").isDisabled());
  await page.keyboard.press("Escape");
  console.log("Grid copy and value viewer passed");
}

async function rowSelection(page) {
  const { btn, runSql, snap } = helpers(page);
  const copies = () => page.evaluate(() => window.copied);
  const last = async () => (await copies()).at(-1);
  const chosen = page.locator('tbody tr[aria-selected="true"]');
  // An alias keeps the result read only, like a join or a keyless table.
  await runSql(
    "select id as n, name from customers order by id limit 5",
    false,
  );
  const cell = page
    .locator("tbody td")
    .getByText("Olivia Bennett", { exact: true });
  await cell.click();
  assert.equal(await chosen.count(), 1);
  await page.keyboard.press(mod + "+c");
  await page.getByRole("status").getByText("Copied 1 row").waitFor();
  assert.equal(await last(), "n\tname\n1\tOlivia Bennett");

  await btn("Select row 3").click({ modifiers: ["Shift"] });
  assert.equal(await chosen.count(), 3);
  assert.ok(await page.evaluate(() => getSelection().isCollapsed));
  await page.getByText(/3 selected/).waitFor();
  await btn("Select row 2").click({ modifiers: [mod] });
  assert.equal(await chosen.count(), 2);
  await page.keyboard.press(mod + "+c");
  await page.getByRole("status").getByText("Copied 2 rows").waitFor();
  assert.deepEqual(
    (await last()).split("\n").map((line) => line.split("\t")[0]),
    ["n", "1", "3"],
  );
  await snap("rows-selected-light");
  await btn("Select row 3").click({ button: "right" });
  await btn("Copy 2 rows as JSON").click();
  assert.equal(JSON.parse(await last()).length, 2);
  await btn("Copy rows").click();
  await page.getByText("Copy 2 rows (selected)").waitFor();
  await page.keyboard.press("Escape");

  // Select all covers every loaded row, not only the page on screen.
  await runSql("select id as n from orders order by id limit 130", false);
  await btn("Select row 1").click();
  await page.keyboard.press(mod + "+a");
  await page.keyboard.press(mod + "+c");
  await page.getByRole("status").getByText("Copied 130 rows").waitFor();
  assert.equal((await last()).split("\n").length, 131);
  await page.keyboard.press("Escape");
  assert.equal(await chosen.count(), 0);
  await btn("Select all rows").click();
  await page.getByText(/130 selected/).waitFor();
  await btn("Select all rows").click();
  assert.equal(await chosen.count(), 0);

  // Editable results still open the editor on a plain click.
  await runSql("select id, name from customers order by id limit 3", false);
  await cell.click();
  await page.locator(".cell-input").waitFor();
  const before = (await copies()).length;
  await page.keyboard.press(mod + "+a");
  await page.keyboard.press(mod + "+c");
  assert.equal((await copies()).length, before);
  await page.keyboard.press("Escape");
  await page.locator(".cell-input").waitFor({ state: "detached" });
  await btn("Select row 2").click();
  assert.equal(await page.locator(".cell-input").count(), 0);
  assert.equal(await chosen.count(), 1);
  console.log("Row selection and copy passed");
}

async function removal(browser, suffix, options) {
  const { page, errors, operations } = await launch(browser, options);
  const { btn, snap } = helpers(page);
  const narrow = suffix === "mobile";
  const sidebar = async () => {
    if (narrow && (await btn("Show sidebar").count()))
      await btn("Show sidebar").click();
  };
  const source = (name) => page.locator(".source").getByLabel(name).first();
  await sidebar();
  await btn("New connection").first().click();
  if (narrow) await page.getByLabel("Database engine").selectOption("SQLite");
  else await page.locator("dialog").getByLabel("SQLite").click();
  await btn("In memory").click();
  await page.getByLabel("Connection name").fill("Scratch");
  await btn("Connect").click();
  await page.locator("dialog").waitFor({ state: "detached" });

  // A live saved connection goes in one step and stays gone.
  await sidebar();
  await source("Scratch").click({ button: "right" });
  await btn("Remove connection").click();
  await btn("Remove").click();
  await source("Scratch").waitFor({ state: "detached" });
  assert.equal(operations.at(-1), "close");
  assert.deepEqual(
    await page.evaluate(() => JSON.parse(localStorage.getItem("profiles"))),
    [],
  );

  await sidebar();
  await source("Storefront").click({ button: "right" });
  await btn("Remove connection").waitFor();
  await snap("connection-menu-" + suffix);
  await btn("Remove connection").click();
  await btn("Remove").waitFor();
  await snap("connection-remove-" + suffix);
  await btn("Cancel").click();
  assert.equal(await source("Storefront").count(), 1);
  await sidebar();
  await source("Storefront").click({ button: "right" });
  await btn("Remove connection").click();
  await btn("Remove").click();
  await page.locator(".source").first().waitFor({ state: "detached" });
  await snap("connection-empty-" + suffix);

  // The choice survives a restart, which must not reopen the sample.
  operations.length = 0;
  await page.reload();
  await btn("Open sample database").waitFor();
  assert.ok(!operations.includes("sample"));
  await btn("Open sample database").click();
  await page.getByText("Olivia Bennett", { exact: true }).waitFor();
  await page.reload();
  await page.getByText("Olivia Bennett", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  await page.close();
}

async function structure(page) {
  const { btn, snap } = helpers(page);
  await page
    .locator('aside [title^="order_items · "]')
    .click({ button: "right" });
  await btn("Open structure").click();
  const indexes = page.getByRole("region", { name: "Indexes" });
  await indexes
    .getByText("sqlite_autoindex_order_items_1", { exact: true })
    .waitFor();
  const constraints = page.getByRole("region", { name: "Constraints" });
  await constraints.getByText("(order_id, product_id)").waitFor();
  await constraints
    .getByText("(product_id) references products", { exact: true })
    .waitFor();
  const ddl = page.getByRole("region", { name: "DDL" }).locator("pre");
  assert.match(await ddl.innerText(), /^CREATE TABLE order_items \(/);
  await snap("structure-details-light");
  await btn("Copy DDL").click();
  assert.match(
    await page.evaluate(() => window.copied.at(-1)),
    /PRIMARY KEY \(order_id, product_id\)/,
  );
  await btn("Add column").first().click();
  await page.getByLabel("Column name").fill("note");
  await btn("Preview SQL").click();
  await btn("Apply change").click();
  await page
    .getByRole("region", { name: "DDL" })
    .getByText(/"note" text/i)
    .waitFor();
  console.log("Structure details passed");
}

// Captures the new screens in another theme or width. Assertions live in
// the journeys above; this pass only checks that each screen renders.
async function gallery(page, suffix) {
  const { btn, runSql, snap } = helpers(page);
  const narrow = suffix === "mobile";
  await runSql(
    "begin; update customers set city = 'Gallery' where id = 2; select id, name, city from customers order by id limit 5",
  );
  await page.locator(".transaction").waitFor();
  await snap("transaction-open-" + suffix);
  await page
    .locator("tbody td")
    .getByText("Olivia Bennett", { exact: true })
    .click({ button: "right" });
  await btn("View value").waitFor();
  await snap("cell-menu-" + suffix);
  await page.keyboard.press("Escape");
  await btn("Select row 1").click();
  await btn("Select row 3").click({ modifiers: ["Shift"] });
  await page.keyboard.press(mod + "+c");
  await page.getByRole("status").getByText("Copied 3 rows").waitFor();
  await snap("rows-selected-" + suffix);
  await runSql(
    `select '{"customer":{"id":1,"tags":["vip",null]}}' as payload`,
    false,
  );
  await page.locator("tbody td").nth(1).click({ button: "right" });
  await btn("View value").click();
  await page.getByLabel("Value of payload").waitFor();
  await snap("value-viewer-" + suffix);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Close", exact: true })
    .first()
    .click();
  if (narrow) await btn("Show sidebar").click();
  await page
    .locator('aside [title^="order_items · "]')
    .click({ button: "right" });
  await btn("Open structure").click();
  await page.getByRole("region", { name: "DDL" }).locator("pre").waitFor();
  await page.getByRole("region", { name: "Indexes" }).scrollIntoViewIfNeeded();
  await snap("structure-details-" + suffix);
}

async function main() {
  fs.mkdirSync("screenshots", { recursive: true });
  // QUERYDECK_VIDEO=1 slows the light journey down and records it.
  const video = process.env.QUERYDECK_VIDEO === "1";
  const browser = await chromium.launch({
    channel: nativeWindows ? "msedge" : "chrome",
    slowMo: video ? 300 : 0,
  });
  try {
    const { page, errors, operations } = await launch(browser, {
      viewport: { width: 1380, height: 860 },
      colorScheme: "light",
      ...(video && {
        recordVideo: {
          dir: "screenshots/video",
          size: { width: 1380, height: 860 },
        },
      }),
    });
    if (video) page.setDefaultTimeout(20000);
    await transactions(page, operations);
    await copying(page);
    await keyboard(page);
    await rowSelection(page);
    await structure(page);
    assert.deepEqual(errors, []);
    await page.close();
    for (const [suffix, options] of [
      ["dark", { viewport: { width: 1380, height: 860 }, colorScheme: "dark" }],
      [
        "mobile",
        { viewport: { width: 390, height: 844 }, colorScheme: "light" },
      ],
    ]) {
      const run = await launch(browser, options);
      await gallery(run.page, suffix);
      assert.deepEqual(run.errors, []);
      await run.page.close();
      await removal(browser, suffix, options);
    }
    await removal(browser, "light", {
      viewport: { width: 1380, height: 860 },
      colorScheme: "light",
    });
    console.log("Removing connections passed");
    console.log("Dark and 390px captures passed");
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
