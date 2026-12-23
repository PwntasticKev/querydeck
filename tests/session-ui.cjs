// Browser journey for restoring a session: query drafts, their titles and
// the current tab come back after a restart, together with query history,
// while table tabs and results stay behind. Runs the production bundle
// against the real Rust bridge with networking disabled.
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
};
const OVERDUE = "select * from invoices\nwhere due < now()";
const hour = 60 * 60 * 1000;
const seed = {
  profiles: [billing],
  session: {
    tabs: [
      {
        id: "3",
        db: "db-billing",
        sql: OVERDUE,
        title: "Overdue invoices",
        savedSql: "select * from invoices",
      },
    ],
    current: "3",
  },
  history: [
    {
      id: 5,
      db: "db-billing",
      name: "Billing",
      engine: "PostgreSQL",
      location: "billing",
      address: "demo@db.invalid:5432 / billing",
      title: "Overdue invoices",
      tab: "3",
      sql: "select count(*) from invoices",
      started: Date.now() - hour,
      status: "Completed",
      summary: "1 row",
      ms: 12,
      pinned: true,
    },
  ],
};

async function launch(browser, options) {
  const page = await browser.newPage(options);
  page.setDefaultTimeout(5000);
  const errors = [];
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
    if (["open", "test"].includes(message.op))
      return page.evaluate(
        (id) => window.receive({ id, error: "Blocked in this test" }),
        message.id,
      );
    db.stdin.write(raw + "\n");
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
  return { page, errors };
}

const tab = (page, title) =>
  page
    .locator(".tabs .strip button[aria-pressed]")
    .getByText(title, { exact: true });
const current = (page) =>
  page
    .locator('.tabs .strip button[aria-pressed="true"]')
    .getAttribute("aria-label");
const editorText = (page) => page.locator(".cm-content").innerText();

async function journey(browser, shots) {
  const { page, errors } = await launch(browser, {
    viewport: { width: 1280, height: 800 },
    colorScheme: "light",
    ...(process.env.VIDEO && {
      recordVideo: {
        dir: process.env.VIDEO,
        size: { width: 1280, height: 800 },
      },
    }),
  });
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  const snap = (name) =>
    shots && page.screenshot({ path: `${shots}/${name}.png` });

  // A saved draft on a connection that is not open yet comes back as the
  // current tab, with its unsaved edit and its title.
  await tab(page, "Overdue invoices").waitFor();
  assert.equal(await current(page), "Overdue invoices");
  assert.match(await editorText(page), /where due < now\(\)/);

  // New work in this session: a sample query and a table tab.
  const before = await current(page);
  await page.getByRole("button", { name: "Storefront" }).first().click();
  await page.waitForFunction(
    (title) =>
      document
        .querySelector('.tabs .strip button[aria-pressed="true"]')
        ?.getAttribute("aria-label") !== title,
    before,
  );
  const fresh = await current(page);
  assert.notEqual(fresh, "Query 3", "new tabs must not reuse a restored id");
  await page.locator(".cm-content").fill("select 42 as restored_marker");
  await page.keyboard.press(mod + "+Enter");
  await page.getByRole("cell", { name: "42", exact: true }).waitFor();
  await page.getByRole("button", { name: "orders", exact: true }).click();
  await tab(page, "orders").waitFor();
  await tab(page, fresh).click();
  await page
    .locator(".cm-content")
    .fill("select 42 as restored_marker -- next");
  await snap("before-restart");

  await page.reload();

  // Drafts and the current tab return; the table tab and results do not.
  await tab(page, "Overdue invoices").waitFor();
  await tab(page, fresh).waitFor();
  assert.equal(await tab(page, "orders").count(), 0);
  assert.equal(await current(page), fresh);
  assert.match(await editorText(page), /restored_marker -- next/);
  await snap("after-restart");

  // History keeps the earlier session's runs, pinned items included, and
  // numbers new runs after them.
  await page.getByRole("button", { name: "Query history" }).first().click();
  const dialog = page.locator("dialog");
  await dialog.getByText("select 42 as restored_marker").first().waitFor();
  await dialog.getByText("select count(*) from invoices").first().waitFor();
  await snap("history");
  await page.keyboard.press("Escape");
  await page.locator(".cm-content").fill("select 7 as next_run");
  await page.keyboard.press(mod + "+Enter");
  await page.getByRole("cell", { name: "7", exact: true }).waitFor();
  const ids = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("history")).map((item) => item.id),
  );
  assert.equal(new Set(ids).size, ids.length, "history ids must stay unique");
  assert.ok(ids[0] > 5);

  if (shots) {
    await page.emulateMedia({ colorScheme: "dark" });
    await page.mouse.move(700, 600);
    await page.waitForTimeout(400);
    await snap("dark");
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200);
    await snap("mobile");
  }
  assert.deepEqual(errors, []);
  await page.close();
}

async function main() {
  const browser = await chromium.launch({
    channel: process.platform === "win32" ? "msedge" : "chrome",
    slowMo: process.env.VIDEO ? 350 : 0,
  });
  try {
    await journey(browser, process.env.SHOTS);
    console.log("Restoring drafts, the current tab and history passed");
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
