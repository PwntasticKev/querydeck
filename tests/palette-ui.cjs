// Browser journey for the command palette: opening it anywhere, moving and
// choosing by keyboard, focus coming back, history opening as a draft, runs
// still going through the write review, and searching 1,000 relations. Runs
// the production bundle against the real Rust bridge with networking disabled.
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");

const db = spawn(require("./fixture-path.cjs"), [], {
  stdio: ["pipe", "pipe", "inherit"],
});
const replies = [];
require("readline")
  .createInterface({ input: db.stdout })
  .on("line", (raw) =>
    replies
      .at(-1)
      ?.evaluate((v) => window.receive(v), JSON.parse(raw))
      .catch(console.error),
  );

const billing = {
  id: "db-billing",
  engine: "PostgreSQL",
  name: "Billing",
  host: "db.invalid",
  user: "demo",
  port: 5432,
  database: "billing",
  environment: "production",
};
const REMOVE = "delete from customers\nwhere id = 48";
const mod = process.platform === "darwin" ? "Meta" : "Control";
// The catalog lists up to 1,000 relations. The sample supplies the rest.
const EXTRA = Array.from(
  { length: 980 },
  (_, i) => `create table warehouse_stock_${i} (id integer primary key);`,
).join("");

async function launch(browser, options) {
  const { identity } = await import("../ui/navigation.mjs");
  const seed = {
    profiles: [billing],
    history: [
      {
        id: 2,
        db: "sample",
        identity: identity({ id: "sample", engine: "SQLite" }),
        name: "Storefront",
        engine: "SQLite",
        location: "In memory",
        address: "In memory",
        title: "Cleanup",
        tab: "none",
        sql: REMOVE,
        started: Date.now(),
        status: "Completed",
        ms: 1,
      },
    ],
  };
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
    if (["open", "test"].includes(message.op))
      return page.evaluate(
        (id) => window.receive({ id, error: "Blocked in this test" }),
        message.id,
      );
    db.stdin.write(raw + "\n");
    if (message.op === "sample")
      db.stdin.write(
        JSON.stringify({ id: 0, op: "query", db: "sample", sql: EXTRA }) + "\n",
      );
  });
  replies.push(page);
  await page.addInitScript((seed) => {
    window.ipc = { postMessage: window.bridge };
    if (localStorage.getItem("seeded")) return;
    localStorage.setItem("seeded", "1");
    for (const [key, value] of Object.entries(seed))
      localStorage.setItem(key, JSON.stringify(value));
  }, seed);
  await page.goto("https://strata.test/");
  await page.getByText("Olivia Bennett", { exact: true }).waitFor();
  return { page, errors, operations };
}

async function journey(browser, shots) {
  const { page, errors, operations } = await launch(browser, {
    viewport: { width: 1280, height: 800 },
    colorScheme: "light",
  });
  const snap = (name) =>
    shots && page.screenshot({ path: `${shots}/${name}.png` });
  const palette = page.locator("dialog:has(.palette)");
  const input = palette.getByRole("combobox");
  const active = palette.locator('[role="option"][aria-selected="true"]');
  const activeText = () => active.innerText();
  const open = async (text = "") => {
    await page.keyboard.press(mod + "+k");
    await input.waitFor();
    if (text) await page.keyboard.type(text);
  };
  const closed = () => palette.waitFor({ state: "detached" });
  const currentTab = () =>
    page
      .locator('.tabs .strip button[aria-pressed="true"]')
      .getAttribute("aria-label");
  const isTab = (title) =>
    page.waitForFunction(
      (title) =>
        document
          .querySelector('.tabs .strip button[aria-pressed="true"]')
          ?.getAttribute("aria-label") === title,
      title,
    );
  const queries = () => operations.filter((op) => op === "query").length;
  const editor = page.locator(".cm-content");
  const query = await currentTab();

  // Opening and typing ask the database for nothing. Escape hands the
  // cursor back to where it was in the editor.
  await editor.click();
  await page.keyboard.press(mod + "+a");
  await page.keyboard.type("select 1 as a");
  await page.keyboard.press("ArrowLeft");
  const before = operations.length;
  await open();
  assert.ok(await input.evaluate((e) => e === document.activeElement));
  await palette.getByText("Tables and views").waitFor();
  await snap("palette");
  await page.keyboard.type("stock");
  await palette.getByText("30 of 980").waitFor();
  assert.equal(operations.length, before, "the palette loads nothing");
  await page.keyboard.press("Escape");
  await closed();
  await page.waitForFunction(() =>
    document.activeElement.classList.contains("cm-content"),
  );
  await page.keyboard.type("bc");
  assert.equal(await editor.innerText(), "select 1 as bca");
  // The same shortcut closes it.
  await open();
  await page.keyboard.press(mod + "+k");
  await closed();

  // Arrows wrap, and Enter opens a table through the sidebar's handler.
  await open("orders");
  assert.match(await activeText(), /^orders/);
  await page.keyboard.press("ArrowUp");
  assert.equal(
    await palette
      .locator('[role="option"]:not([aria-disabled])')
      .last()
      .getAttribute("aria-selected"),
    "true",
  );
  await page.keyboard.press("ArrowDown");
  assert.match(await activeText(), /^orders/);
  await snap("palette-search");
  await page.keyboard.press("Enter");
  await closed();
  await isTab("orders");
  await page.locator("tbody tr").first().waitFor();
  assert.ok(operations.includes("page"));

  // Untouched, Enter returns to the previous tab.
  await open();
  await page.keyboard.press("Enter");
  await isTab(query);

  // An earlier write opens as a draft and does not run.
  let ran = queries();
  await open("delete customers");
  assert.match(await activeText(), /delete from customers where id = 48/);
  await page.keyboard.press("Enter");
  await closed();
  await page.waitForFunction(() =>
    document.querySelector(".cm-content")?.innerText.startsWith("delete from"),
  );
  assert.notEqual(await currentTab(), query);
  assert.equal(queries(), ran);

  // Running it from the palette still stops at the write review, for the
  // whole editor and for the statement at the cursor.
  for (const command of [">run selection", ">run current"]) {
    await open(command);
    assert.match(await activeText(), /^Run /);
    await page.keyboard.press("Enter");
    await closed();
    await page.locator("dialog .review").waitFor();
    await page.keyboard.press("Escape");
    await page.locator("dialog .review").waitFor({ state: "detached" });
    assert.equal(queries(), ran, command + " must wait for the review");
    // Focus survives the palette and the dialog it led to.
    await page.waitForFunction(() =>
      document.activeElement.classList.contains("cm-content"),
    );
  }

  // Something unavailable says why and cannot be chosen.
  await open(">cancel query");
  const cancel = palette.getByRole("option", { name: /Cancel query/ });
  assert.equal(await cancel.getAttribute("aria-disabled"), "true");
  assert.match(await cancel.innerText(), /No query is running/);
  await page.keyboard.press("Enter");
  await cancel.click({ force: true });
  assert.ok(await palette.isVisible());
  assert.ok(await input.evaluate((e) => e === document.activeElement));
  await page.keyboard.press("Escape");
  await closed();

  // Commands use the app's own handlers and show the current shortcuts.
  await open(">find tables");
  assert.match(await activeText(), /Shift F/);
  await page.keyboard.press("Enter");
  await closed();
  await page.waitForFunction(
    () => document.activeElement.getAttribute("aria-label") === "Find tables",
  );
  await page.getByRole("button", { name: "Command palette" }).click();
  await page.keyboard.type(">switch theme");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() =>
    document.querySelector(".app").classList.contains("dark"),
  );
  await open("ware");
  await snap("palette-dark");
  await page.keyboard.press("Escape");
  await closed();

  // A saved connection reconnects the way its sidebar row does.
  await open("production");
  assert.match(await activeText(), /Billing/);
  await page.keyboard.press("Enter");
  await closed();
  await page.locator("dialog.connect").waitFor();
  assert.ok(operations.includes("open"));
  await page.keyboard.press("Escape");
  await page.locator("dialog.connect").waitFor({ state: "detached" });

  // A keystroke over 1,000 relations stays quick, drawing included.
  await open();
  const times = await input.evaluate(async (node) => {
    const set = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    ).set;
    const times = [];
    for (let i = 0; i < 30; i++) {
      const text = "warehouse stock 9".slice(0, 1 + (i % 17));
      const start = performance.now();
      set.call(node, text);
      node.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((done) => queueMicrotask(done));
      node.closest("dialog").getBoundingClientRect();
      times.push(performance.now() - start);
      await new Promise((done) => requestAnimationFrame(done));
    }
    return times.sort((a, b) => a - b);
  });
  const median = times[times.length >> 1];
  console.log("Palette keystroke, median " + median.toFixed(1) + " ms");
  assert.ok(median < 50, "a keystroke took " + median + " ms");
  await page.keyboard.press("Escape");
  await closed();

  // On a narrow window it opens over the drawer and leaves it behind.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Show sidebar" }).click();
  await page.locator("aside").waitFor();
  await open("customers");
  await snap("palette-narrow");
  await page.keyboard.press("Enter");
  await closed();
  await isTab("customers");
  await page.locator("aside").waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  await page.close();
}

async function main() {
  const browser = await chromium.launch({
    channel: process.platform === "win32" ? "msedge" : "chrome",
  });
  try {
    await journey(browser, process.env.SHOTS);
    console.log("Command palette journey passed");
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
