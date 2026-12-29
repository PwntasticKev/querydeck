// Journey: switch between two connections, then use query history.
// Offline only: same fixture bridge as tests/ui.cjs, SQLite :memory: only.
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");

const flow = process.argv.includes("--flow");
const servers = process.argv.includes("--servers")
  ? require("./history-servers.cjs")
  : null;
const STOREFRONT_SQL =
  "select id, name, city, 41 as storefront_marker from customers where id = 1";
const SCRATCH_SQL = "select 42 as scratch_marker, current_date as created_at";
const FAILED_SQL =
  "select id, total_cents from archived_orders where total_cents > 5000";
const STOREFRONT_DRAFT = "select 'storefront draft' as kept";
const SCRATCH_DRAFT = "select 'scratch draft' as kept";
const DESKTOP = { width: 1380, height: 860 };
const MOBILE = { width: 390, height: 844 };

const db = spawn(require("./fixture-path.cjs"), [], {
  stdio: ["pipe", "pipe", "inherit"],
});

async function setup(page, operations, unexpected) {
  await page.context().setOffline(true);
  await page.route("**/*", (route) => {
    unexpected.push("external resource");
    return route.abort();
  });
  await page.exposeFunction("bridge", (raw) => {
    const message = JSON.parse(raw);
    operations.push([message.op, message.db]);
    if (flow && ["probeupdate", "applyupdate"].includes(message.op))
      return page.evaluate(
        (id) => window.receive({ id, data: "0.5.0" }),
        message.id,
      );
    if (
      (message.op === "test" || message.op === "open") &&
      message.url !== ":memory:"
    ) {
      const local = servers?.authorize(message);
      if (local) {
        db.stdin.write(JSON.stringify(local) + "\n");
        return;
      }
      unexpected.push(message.op);
      return page.evaluate(
        (id) => window.receive({ id, error: "Blocked non-fixture connection" }),
        message.id,
      );
    }
    db.stdin.write(raw + "\n");
  });
  require("readline")
    .createInterface({ input: db.stdout })
    .on("line", (raw) =>
      page
        .evaluate((v) => window.receive(v), JSON.parse(raw))
        .catch(console.error),
    );
  await page.addInitScript(() => {
    window.ipc = { postMessage: window.bridge };
  });
  await page.route("https://strata.test/**", (route) => {
    const file = new URL(route.request().url()).pathname;
    if (!["/", "/app.js", "/app.css"].includes(file)) {
      unexpected.push("unexpected asset");
      return route.abort();
    }
    return route.fulfill({
      path: file === "/" ? "ui/index.html" : "dist" + file,
    });
  });
}

async function main() {
  const nativeWindows = process.platform === "win32";
  const mod = nativeWindows ? "Control" : "Meta";
  const browser = await chromium.launch({
    channel: nativeWindows ? "msedge" : "chrome",
  });
  try {
    const page = await browser.newPage({
      viewport: DESKTOP,
      colorScheme: "light",
    });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const operations = [];
    const unexpected = [];
    if (flow)
      await page.addInitScript(() => {
        window.queryDeckLocalUpdates = true;
      });
    await setup(page, operations, unexpected);
    await page.goto("https://strata.test/");

    const btn = (name) => page.getByRole("button", { name, exact: true });
    const snap = async (name) => {
      await page.mouse.move(1, 1);
      await page.screenshot({
        animations: "disabled",
        path: "screenshots/" + name + ".png",
      });
    };
    const editor = page.locator(".cm-content");
    const tabs = page.locator(".tabs .strip > div");
    const currentTab = page.locator('.tabs .strip button[aria-pressed="true"]');

    const dialog = page.locator("dialog");
    const items = dialog.locator(".history-item");
    const queriesSince = (start) =>
      operations.slice(start).filter(([op]) => op === "query");
    const runSql = async (sql) => {
      await editor.fill(sql);
      await page.keyboard.press(mod + "+Enter");
    };
    const expectConnection = async (name) => {
      await page.waitForFunction(
        (n) => document.querySelector(".source.working")?.innerText.includes(n),
        name,
      );
    };
    const choose = async (name) => {
      await page
        .locator(".source")
        .getByRole("button", { name, exact: true })
        .click();
      await expectConnection(name);
    };
    const expectDraft = async (sql) =>
      page.waitForFunction(
        (s) => document.querySelector(".cm-content")?.innerText === s,
        sql,
      );

    await page.getByText("Olivia Bennett", { exact: true }).waitFor();
    await expectConnection("Storefront");

    if (flow) {
      await require("./flow.cjs")({ page, btn, snap, operations, mod, editor });
      assert.deepEqual(errors, []);
      assert.deepEqual(unexpected, []);
      console.log("Workspace quick actions passed");
      return;
    }
    if (servers) {
      await servers.check({
        page,
        btn,
        snap,
        choose,
        runSql,
        expectConnection,
        operations,
      });
      assert.deepEqual(unexpected, []);
      assert.deepEqual(errors, []);
      return;
    }

    // Storefront: one run, then leave an unsaved draft in the same tab.
    await runSql(STOREFRONT_SQL);
    // The previous table stays on screen until the new result replaces it.
    await page.locator("thead").getByText("storefront_marker").waitFor();
    await page.getByRole("cell", { name: "41", exact: true }).waitFor();
    await editor.fill(STOREFRONT_DRAFT);
    const storefrontTab = await currentTab.getAttribute("aria-label");

    // Scratch: a fresh in-memory SQLite profile.
    await btn("New connection").click();
    const provider = (name) =>
      dialog.getByRole("button", { name, exact: true });
    await provider("SQLite").click();
    await provider("In memory").click();
    await page.getByLabel("Connection name").fill("Scratch");
    await btn("Connect").click();
    await expectConnection("Scratch");
    await runSql(SCRATCH_SQL);
    await page.locator("tbody").getByText("42", { exact: true }).waitFor();
    await runSql(FAILED_SQL);
    await page
      .getByRole("alert")
      .getByText(/no such table/)
      .waitFor();
    await editor.fill(SCRATCH_DRAFT);
    const scratchTab = await currentTab.innerText();
    await require("./tab-ui.cjs")({ page, btn, snap, operations, mod });
    const tabCount = await tabs.count();
    const beforeSwitching = operations.length;

    // Switching restores each connection's last tab and draft, no new tabs.
    assert.equal(await page.locator("aside .source").count(), 2);
    assert.equal(await page.locator("aside .tree").count(), 1);
    await snap("connections-return");
    await btn("Search connections").click();
    await page.getByLabel("Find connections").fill("stoRefr");
    assert.equal(await page.locator("aside .source").count(), 1);
    await page.keyboard.press("Enter");
    await expectConnection("Storefront");
    await expectDraft(STOREFRONT_DRAFT);
    assert.equal(await currentTab.getAttribute("aria-label"), storefrontTab);
    assert.equal(await tabs.count(), tabCount, "Switching added a tab");

    await choose("Scratch");
    await expectDraft(SCRATCH_DRAFT);
    assert.equal(await currentTab.innerText(), scratchTab);
    assert.equal(await tabs.count(), tabCount);

    // Back and forward walk the same visits.
    await btn("Go back").click();
    await expectConnection("Storefront");
    await expectDraft(STOREFRONT_DRAFT);
    await btn("Go forward").click();
    await expectConnection("Scratch");
    await expectDraft(SCRATCH_DRAFT);
    assert.equal(await tabs.count(), tabCount);
    assert.deepEqual(queriesSince(beforeSwitching), [], "Switching ran SQL");

    // History dialog: search, filter, details.
    await btn("Query history").first().click();
    await items.first().waitFor();
    assert.equal(await items.count(), 3);
    const search = page.getByLabel("Search history");
    await search.fill("SCRATCH_MARKER");
    await page.waitForFunction(
      () => document.querySelectorAll("dialog .history-item").length === 1,
    );
    await items.filter({ hasText: SCRATCH_SQL }).waitFor();
    assert.equal(await items.count(), 1);
    await search.fill("");
    await page.waitForFunction(
      () => document.querySelectorAll("dialog .history-item").length === 3,
    );

    const filter = page.getByLabel("Filter by connection");
    await filter.selectOption("sample");
    await page.waitForFunction(
      () => document.querySelectorAll("dialog .history-item").length === 1,
    );
    assert.match(await items.first().innerText(), /storefront_marker/);
    await filter.selectOption({ label: "Scratch" });
    await page.waitForFunction(
      () => document.querySelectorAll("dialog .history-item").length === 2,
    );
    assert.equal(await items.filter({ hasText: "storefront" }).count(), 0);
    await filter.selectOption("all");
    await page.waitForFunction(
      () => document.querySelectorAll("dialog .history-item").length === 3,
    );

    // A failed run keeps its error in the details.
    await items.filter({ hasText: FAILED_SQL }).click();
    await dialog.getByText(/no such table/).waitFor();
    await snap("history-light");

    await items.filter({ hasText: STOREFRONT_SQL }).click();
    await dialog
      .locator(".history-name")
      .filter({ hasText: "Storefront" })
      .waitFor();
    assert.equal(await dialog.getByText(/no such table/).count(), 0);

    // Open as draft: new tab on the original connection, nothing runs.
    const beforeDraft = operations.length;
    await btn("Open as draft").click();
    await dialog.waitFor({ state: "detached" });
    await expectConnection("Storefront");
    await expectDraft(STOREFRONT_SQL);
    assert.equal(await tabs.count(), tabCount + 1);
    assert.notEqual(await currentTab.getAttribute("aria-label"), storefrontTab);
    assert.deepEqual(queriesSince(beforeDraft), [], "Open as draft ran SQL");

    // Dark and 390px captures of the dialog.
    await btn("Switch theme").click();
    await btn("Query history").first().click();
    await items.filter({ hasText: FAILED_SQL }).click();
    await dialog.getByText(/no such table/).waitFor();
    await btn("Pin query").click();
    await page.getByLabel("Filter by status").selectOption("Pinned");
    assert.equal(await items.count(), 1);
    await page.getByLabel("Filter by status").selectOption("Failed");
    assert.equal(await items.count(), 1);
    await page.getByLabel("Filter by status").selectOption("all");
    await snap("history-dark");
    await page.setViewportSize(MOBILE);
    await snap("history-mobile");
    const box = await dialog.boundingBox();
    assert.ok(
      box.x >= 0 && box.x + box.width <= MOBILE.width,
      "Dialog overflows",
    );
    await page.keyboard.press("Escape");
    await snap("navigation-mobile");
    await page.setViewportSize(DESKTOP);
    await page.keyboard.press(mod + "+Shift+h");
    await items.filter({ hasText: FAILED_SQL }).click();
    await btn("Go to tab").click();
    await expectDraft(SCRATCH_DRAFT);
    await page
      .locator(".source.working")
      .getByRole("button", { name: "Connection actions" })
      .click();
    await btn("Disconnect").click();
    await dialog.getByRole("button", { name: "Disconnect" }).click();
    await expectConnection("Storefront");
    await btn("Query history").first().click();
    await items.filter({ hasText: FAILED_SQL }).click();
    await btn("Reconnect for draft").click();
    const beforeReconnect = operations.length;
    await btn("Connect").click();
    await expectConnection("Scratch");
    await expectDraft(FAILED_SQL);
    assert.deepEqual(queriesSince(beforeReconnect), []);
    await btn("Query history").first().click();
    await btn("Clear history").click();
    await btn("Clear unpinned").click();
    assert.equal(await items.count(), 1);
    await btn("Remove from history").click();
    await dialog.getByText("Run a query to see it here.").waitFor();
    await page.keyboard.press("Escape");
    assert.equal(
      await page.evaluate(() =>
        JSON.stringify(localStorage).includes("scratch_marker"),
      ),
      false,
    );

    await require("./tab-ui.cjs").overflow({ page, btn, snap, operations });
    assert.deepEqual(unexpected, []);
    assert.deepEqual(errors, []);
    console.log(
      "Connection return, back and forward, and query history passed",
    );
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
