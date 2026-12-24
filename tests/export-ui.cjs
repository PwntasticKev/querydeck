// Browser journey for exports: a full query result as JSON, cancelling a
// running export, SQL that may not run again, and a table as SQL INSERT. Runs
// the production bundle against the real Rust bridge with networking
// disabled. The bridge writes into a temporary folder in place of the native
// save dialog.
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "querydeck-export-ui-"));
const file = (extension) => path.join(folder, "export." + extension);
const db = spawn(require("./fixture-path.cjs"), [], {
  stdio: ["pipe", "pipe", "inherit"],
  env: { ...process.env, QUERYDECK_EXPORT_DIR: folder },
});

async function journey(page) {
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const snap = async (name) => {
    await page.mouse.move(1, 1);
    await page.screenshot({
      animations: "disabled",
      path: "screenshots/" + name + ".png",
    });
  };
  const status = page.locator(".export-status");
  const format = (name) => page.getByRole("radio", { name, exact: true });
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  const run = async (sql) => {
    await page.locator(".cm-content").click();
    await page.keyboard.press(mod + "+A");
    await page.keyboard.insertText(sql);
    await page.keyboard.press(mod + "+Enter");
  };
  await page.getByText("Olivia Bennett", { exact: true }).waitFor();

  // Every row of a query, past the 1,000 the grid keeps.
  await run("select a.id, a.city from customers a, customers b");
  await page.getByText(/limit reached/).waitFor();
  await btn("Export data").click();
  await page.getByText("Full export runs this SELECT again").waitFor();
  await page.getByText(/more rows than are loaded/).waitFor();
  await format("JSON").check();
  await snap("export-query");
  await btn("Export full result").click();
  await status.getByText(/^Exported 2,304 rows of .+ to JSON$/).waitFor();
  const rows = JSON.parse(fs.readFileSync(file("json"), "utf8"));
  assert.equal(rows.length, 48 * 48);
  assert.equal(typeof rows[0].id, "number");
  await btn("Dismiss export message").click();
  await status.waitFor({ state: "detached" });

  // A cancelled export leaves the file it would have replaced alone.
  fs.writeFileSync(file("ndjson"), "previous");
  await run("select a.id from orders a, orders b, orders c, orders d");
  await page.getByText(/limit reached/).waitFor();
  await btn("Export data").click();
  assert.equal(await format("JSON").isChecked(), true, "remembers the format");
  await format("NDJSON").check();
  await btn("Export full result").click();
  await status.getByText(/NDJSON · [\d,]+ rows written$/).waitFor();
  await snap("export-progress");
  // Work in other tabs keeps the export in view.
  await page.evaluate(() => window.requestQuit());
  await page.getByText(/An export is still being written/).waitFor();
  await btn("Cancel").click();
  await btn("Cancel export").click();
  await status.getByText(/cancelled\. No file was changed\.$/).waitFor();
  assert.equal(fs.readFileSync(file("ndjson"), "utf8"), "previous");
  assert.deepEqual(fs.readdirSync(folder).sort(), [
    "export.json",
    "export.ndjson",
  ]);

  // SQL that needed a review is never run a second time.
  await run("select upper(name), hex(id) from customers limit 3");
  await btn("Run SQL").click();
  await page.getByText("hex(id)", { exact: true }).first().waitFor();
  await btn("Export data").click();
  await page.getByText(/only the loaded rows can be exported/).waitFor();
  assert.equal(await btn("Export full result").isDisabled(), true);
  assert.equal(await btn("Export loaded rows").isEnabled(), true);
  await snap("export-refused");
  await page.keyboard.press("Escape");

  // A whole table from the sidebar, without opening it.
  await page.locator('aside [title^="orders · "]').click({ button: "right" });
  await btn("Export data…").click();
  await format("SQL INSERT").check();
  await snap("export-table-formats");
  await btn("Export table").click();
  await status.getByText(/^Exported [\d,]+ rows of orders to SQL/).waitFor();
  const script = fs.readFileSync(file("sql"), "utf8").trimEnd().split("\n");
  const shown = await status.innerText();
  assert.ok(shown.includes(script.length.toLocaleString("en-US")), shown);
  assert.match(script[0], /^INSERT INTO "main"\."orders" \("id", .+\);$/);
}

async function main() {
  fs.mkdirSync("screenshots", { recursive: true });
  const browser = await chromium.launch({
    channel: process.platform === "win32" ? "msedge" : "chrome",
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 1380, height: 860 },
      colorScheme: "light",
      locale: "en-US",
    });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.context().setOffline(true);
    await page.route("**/*", (route) => route.abort());
    await page.route("https://strata.test/**", (route) => {
      const name = new URL(route.request().url()).pathname;
      if (!["/", "/app.js", "/app.css"].includes(name)) return route.abort();
      return route.fulfill({
        path: name === "/" ? "ui/index.html" : "dist" + name,
      });
    });
    await page.exposeFunction("bridge", (raw) => {
      const { op, destination } = JSON.parse(raw);
      assert.equal(destination, undefined);
      if (!["quit", "stay"].includes(op)) db.stdin.write(raw + "\n");
    });
    require("node:readline")
      .createInterface({ input: db.stdout })
      .on("line", (raw) =>
        page
          .evaluate((v) => window.receive(v), JSON.parse(raw))
          .catch(console.error),
      );
    await page.addInitScript(() => {
      window.ipc = { postMessage: window.bridge };
    });
    await page.goto("https://strata.test/");
    await journey(page);
    assert.deepEqual(errors, []);
    console.log("Export journey passed");
  } finally {
    await browser.close();
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    db.stdin.end();
    db.once("exit", () => fs.rmSync(folder, { recursive: true, force: true }));
  });
