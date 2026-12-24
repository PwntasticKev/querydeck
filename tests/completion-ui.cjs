// Browser journey for SQL completion: columns without a dot, ranking, foreign
// key joins, lazy metadata and stale replies. Runs the production bundle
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

async function main() {
  fs.mkdirSync("screenshots", { recursive: true });
  const browser = await chromium.launch({
    channel: nativeWindows ? "msedge" : "chrome",
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 1380, height: 860 },
      colorScheme: "light",
    });
    page.setDefaultTimeout(5000);
    const errors = [];
    // Metadata requests by operation and table, in the order they were sent.
    const requests = [];
    // Replies to operations named here wait until `release` is called.
    const hold = new Set();
    const held = [];
    const ops = new Map();
    let catalogs = 0;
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
      const { id, op, table } = JSON.parse(raw);
      ops.set(id, op);
      if (["columns", "details", "schemas"].includes(op))
        requests.push(op + " " + table);
      db.stdin.write(raw + "\n");
    });
    const deliver = (reply) =>
      page.evaluate((v) => window.receive(v), reply).catch(console.error);
    require("readline")
      .createInterface({ input: db.stdout })
      .on("line", (raw) => {
        const reply = JSON.parse(raw);
        if (hold.has(ops.get(reply.id))) held.push(reply);
        else
          deliver(reply).then(() => {
            if (ops.get(reply.id) === "catalog") catalogs++;
          });
      });
    await page.addInitScript(() => {
      window.ipc = { postMessage: window.bridge };
    });
    await page.goto("https://strata.test/");
    await page.getByText("Olivia Bennett", { exact: true }).waitFor();

    const editor = page.locator(".cm-content");
    const popup = page.locator(".cm-tooltip-autocomplete");
    const type = (text) => page.keyboard.type(text, { delay: 15 });
    const text = () =>
      page.evaluate(() =>
        [...document.querySelectorAll(".cm-line")]
          .map((line) => line.textContent)
          .join("\n"),
      );
    // Replaces the draft, leaving the caret where `|` is, then types there.
    async function at(sql, typed) {
      await page.keyboard.press("Escape");
      await editor.fill(sql.replace("|", ""));
      await page.keyboard.press(mod + (nativeWindows ? "+End" : "+ArrowDown"));
      for (let i = sql.length - 1 - sql.indexOf("|"); i > 0; i--)
        await page.keyboard.press("ArrowLeft");
      await type(typed);
    }
    async function top(label, detail) {
      const first = popup.locator("li").first();
      try {
        await popup.locator("li[aria-selected]").waitFor();
        await page.waitForFunction(
          (want) =>
            document.querySelector(
              ".cm-tooltip-autocomplete li .cm-completionLabel",
            )?.textContent === want,
          label,
        );
      } catch (e) {
        throw new Error(
          `Expected ${label} first in:\n` +
            (await popup.allInnerTexts()).join("\n") +
            "\nfor:\n" +
            (await text()),
          { cause: e },
        );
      }
      if (detail)
        assert.equal(
          await first.locator(".cm-completionDetail").innerText(),
          detail,
        );
    }
    // Pastes over the whole draft; `fill` is slow for long scripts.
    async function paste(sql) {
      await editor.click();
      await page.keyboard.press(mod + "+a");
      await editor.evaluate((node, sql) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", sql);
        node.dispatchEvent(
          new ClipboardEvent("paste", {
            clipboardData,
            bubbles: true,
            cancelable: true,
          }),
        );
      }, sql);
    }
    // Runs the draft, which changes the schema, and waits for the new catalog.
    async function runDdl() {
      const seen = catalogs;
      await page.keyboard.press(mod + "+Enter");
      await page.getByRole("button", { name: "Run SQL", exact: true }).click();
      for (let i = 0; catalogs === seen; i++) {
        assert.ok(i < 200, "The catalog did not refresh.");
        await page.waitForTimeout(50);
      }
      await editor.click();
    }
    // Accepting right after the popup opens is ignored on purpose.
    async function accept() {
      await page.waitForTimeout(100);
      await page.keyboard.press("Enter");
      await popup.waitFor({ state: "detached" });
    }

    // Nothing is loaded until a table's columns are wanted.
    await editor.click();
    await at("|", "select * from ord");
    await top("orders", "table");
    assert.deepEqual(requests, []);
    await accept();
    await type(" where st");
    await top("status", "orders · text");
    assert.deepEqual(requests, ["columns orders"]);
    await accept();
    assert.equal(await text(), "select * from orders where status");

    // Columns also work before the FROM clause.
    await at("select | from orders", "tot");
    await top("total_cents", "orders · integer");
    await accept();
    assert.equal(await text(), "select total_cents from orders");

    // A finished word does not swallow Enter.
    await at("select | from orders", "status");
    await top("status");
    await page.waitForTimeout(100);
    await page.keyboard.press("Enter");
    assert.match(await text(), /^select status\n\s+from orders$/);

    // The foreign key completes the join; shared names get their alias.
    await at("|", "select * from customers c join orders o on ");
    await top("o.customer_id = c.id", "foreign key");
    await page.screenshot({
      animations: "disabled",
      path: "screenshots/completion-join.png",
    });
    await accept();
    await type(" where i");
    await top("c.id", "customers · integer");
    await page.screenshot({
      animations: "disabled",
      path: "screenshots/completion-columns.png",
    });
    await accept();
    assert.equal(
      await text(),
      "select * from customers c join orders o on o.customer_id = c.id where c.id",
    );
    // Each table was asked about once, whatever was typed since.
    assert.deepEqual(requests.toSorted(), [
      "columns customers",
      "columns orders",
      "details customers",
      "details orders",
    ]);

    // Functions bring their parentheses, and the caret lands inside.
    await at("|", "select coun");
    await top("count");
    await accept();
    await type("*");
    assert.equal(await text(), "select count(*)");

    // Strings and comments stay quiet.
    await at("|", "select 'stat");
    await page.waitForTimeout(400);
    assert.equal(await popup.count(), 0);

    // Slow metadata never holds up typing or the other suggestions, and a
    // reply from before a catalog refresh is dropped.
    hold.add("columns");
    await at("select | from products", "su");
    await top("sum");
    assert.equal(requests.at(-1), "columns products");
    await at("|", "alter table products add column summary text");
    await runDdl();
    hold.clear();
    const count = requests.length;
    await at("select | from products", "su");
    // Columns keep the table's order, so the new one comes last.
    const fresh = async () => {
      await top("supplier_id", "products · integer");
      const labels = await popup.locator(".cm-completionLabel").allInnerTexts();
      assert.deepEqual(labels.slice(0, 2), ["supplier_id", "summary"]);
    };
    await fresh();
    assert.deepEqual(requests.slice(count), ["columns products"]);
    assert.equal(held.length, 1);
    await deliver(held.pop());
    await page.waitForTimeout(200);
    await fresh();

    // A catalog of 1,000 relations and a long script stay responsive.
    const tables = Array.from(
      { length: 1000 },
      (_, i) => `create table bulk_${i} (bulk_id integer, note_${i} text);`,
    ).join(" ");
    await paste(tables);
    await runDdl();
    await paste("select id from orders where id = 1;\n".repeat(1500));
    const before = requests.length;
    await type("select * from bulk_77");
    await top("bulk_77");
    const slowest = await page.evaluate(async () => {
      const view = document.querySelector(".cm-content");
      view.focus();
      let worst = 0;
      for (const letter of "7 where note") {
        const start = performance.now();
        document.execCommand("insertText", false, letter);
        await new Promise((done) => setTimeout(done, 130));
        worst = Math.max(worst, performance.now() - start - 130);
      }
      return worst;
    });
    await top("note_777", "bulk_777 · text");
    assert.deepEqual(requests.slice(before), ["columns bulk_777"]);
    assert.ok(slowest < 400, `typing blocked for ${Math.round(slowest)} ms`);
    console.log(`slowest keystroke ${Math.round(slowest)} ms`);

    assert.deepEqual(errors, []);
    console.log("completion journey passed");
  } finally {
    await browser.close();
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.kill());
