const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "strata-ui-"));
const db = spawn(require("./fixture-path.cjs"), [], {
  stdio: ["pipe", "pipe", "inherit"],
});
async function main() {
  const nativeWindows = process.platform === "win32";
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
    page.on("pageerror", (e) => errors.push(e.message));
    const windowActions = [];
    const unexpected = [];
    const file = path.join(tmp, "test.sqlite");
    const moved = path.join(tmp, "moved.sqlite");
    const boot = [
      ["import", "import"],
      ...["sample", "catalog", "query"].map((op) => [op, "sample"]),
    ];
    const operations = [];
    const pageRequests = [];
    await page.context().setOffline(true);
    await page.route("**/*", (route) => {
      unexpected.push("external resource");
      return route.abort();
    });
    await page.exposeFunction("bridge", (raw) => {
      const { op, id, db: target, url } = JSON.parse(raw);
      operations.push([op, target]);
      if (op === "page") pageRequests.push(JSON.parse(raw));
      if (
        (op === "test" || op === "open") &&
        url !== file &&
        url !== moved &&
        url !== ":memory:"
      ) {
        unexpected.push(op);
        return page.evaluate(
          (id) =>
            window.receive({ id, error: "Blocked non-fixture connection" }),
          id,
        );
      }
      if (
        op === "query" &&
        JSON.parse(raw).sql === "select 123 as retired_fixture"
      ) {
        return page.evaluate(
          (id) =>
            window.receive({
              id,
              error:
                "Cancellation could not be confirmed. Reconnect before continuing.",
              retired: true,
            }),
          id,
        );
      }
      if (op === "savescript") {
        assert.match(
          JSON.parse(raw).sql,
          /CREATE TABLE orders[\s\S]+INSERT INTO/,
        );
        return page.evaluate((id) => window.receive({ id, data: null }), id);
      }
      if (op === "exporttable") {
        assert.equal(JSON.parse(raw).destination, undefined);
        return page.evaluate((id) => window.receive({ id, data: null }), id);
      }
      if (op === "openscript") {
        return page.evaluate(
          (id) =>
            window.receive({
              id,
              data: {
                name: "windows.sql",
                sql: "select 1;\r\nselect 314159 as exact_target;",
              },
            }),
          id,
        );
      }
      if (op === "checkupdate") {
        return page.evaluate(
          (id) =>
            window.receive({
              id,
              error: "This development copy cannot accept updates.",
            }),
          id,
        );
      }
      if (op === "dragWindow" || op === "zoomWindow") {
        windowActions.push(op);
        return;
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
    await page.goto("https://strata.test/");
    const btn = (name) => page.getByRole("button", { name, exact: true });
    const snap = async (name) => {
      await page.mouse.move(1, 1);
      await page.screenshot({
        animations: "disabled",
        path: "screenshots/" + name + ".png",
      });
    };
    const name = page.getByText("Olivia Bennett", { exact: true });
    await name.waitFor();
    assert.deepEqual(operations, boot);
    await require("./workspace.cjs").split({ page, snap });
    await require("./panes.cjs")({ page, btn, snap });
    await require("./relation-menu.cjs")({ page, btn, snap, operations });
    await require("./workspace.cjs").editor({
      page,
      btn,
      snap,
      mod: nativeWindows ? "Control" : "Meta",
    });
    const checkInset = async (selector) => {
      const box = await page.locator(selector).first().boundingBox();
      assert.ok(
        (nativeWindows ? box.x < 50 : box.x >= 90) &&
          box.y >= 0 &&
          box.y + box.height <= 48,
        selector,
      );
    };
    await checkInset("aside header svg");
    assert.equal(await page.title(), "QueryDeck");
    await btn("About and updates").click();
    await page
      .getByText("Version " + require("../package.json").version, {
        exact: false,
      })
      .waitFor();
    await snap("updates");
    if (!nativeWindows) {
      await btn("Check local update").click();
      await page
        .getByRole("alert")
        .getByText(/development copy/)
        .or(page.getByText(/development copy/))
        .first()
        .waitFor();
    }
    await btn("Done").click();
    const dragSpace = page.locator(".tabs > .spacer");
    await dragSpace.dblclick();
    await dragSpace.click({ button: "right" });
    await btn("Hide sidebar").click();
    await checkInset(".tabs > button");
    await snap("collapsed");
    await btn("Show sidebar").click();
    await btn("Query 1").click();
    assert.deepEqual(windowActions, ["dragWindow", "zoomWindow"]);
    await snap("light");
    await btn("SQL outline").click();
    const highlighted = page.locator(".cm-outline-section");
    await btn("Select statement at line 1").click();
    assert.equal(
      await btn("Select statement at line 1").getAttribute("aria-current"),
      "true",
    );
    assert.equal(await highlighted.count(), 7);
    await page.locator(".outline .clause").filter({ hasText: "Where" }).click();
    assert.equal(await highlighted.count(), 1);
    assert.match(await highlighted.innerText(), /where joined_at/);
    await page
      .locator('.clause[aria-current="true"]')
      .filter({ hasText: "Where" })
      .waitFor();
    await snap("outline-light");
    await page.keyboard.press("ArrowUp");
    await page
      .locator('.clause[aria-current="true"]')
      .filter({ hasText: "From" })
      .waitFor();
    await btn("Close outline").click();
    const search = page.getByLabel("Find tables");
    await search.fill("CuStOmErS");
    await page
      .locator('aside [title^="orders · "]')
      .waitFor({ state: "detached" });
    await btn("customers").waitFor();
    await search.fill("");
    await page.locator('aside [title^="orders · "]').waitFor();
    await page.locator("tbody tr:first-child .state").click();
    assert.equal(await page.getByLabel("Edit status").inputValue(), "active");
    await page.keyboard.press("Escape");
    await name.click();
    const inline = page.getByRole("textbox", {
      name: "Edit name",
      exact: true,
    });
    await inline.fill("Do not save");
    await btn("Query 1").click({ button: "right" });
    await btn("Query 1").click({ button: "middle" });
    assert.equal(await page.locator("dialog[open]").count(), 0);
    assert.equal(await inline.inputValue(), "Do not save");
    const other = page.getByText("olivia.b@example.com", { exact: true });
    await other.click();
    await other.focus();
    await page.keyboard.press("Enter");
    assert.equal(await inline.inputValue({ timeout: 1200 }), "Do not save");
    await page.keyboard.press("Escape");
    await name.waitFor();
    await name.click();
    await inline.fill("Olivia Sample");
    await snap("result-edit");
    await page.keyboard.press("Enter");
    await page.getByText("Olivia Sample", { exact: true }).waitFor();
    await page.getByText("Olivia Sample", { exact: true }).click();
    await inline.fill("Olivia Bennett");
    await page.keyboard.press("Tab");
    await name.waitFor();
    await page.waitForFunction(
      () => document.activeElement?.innerText === "olivia.b@example.com",
    );
    await btn("Hide sidebar").click();
    await btn("Choose connection").click();
    await snap("switcher");
    await page.keyboard.press("Escape");
    await btn("Show sidebar").click();
    await btn("Switch theme").click();
    await snap("dark");
    await btn("SQL outline").click();
    await page.locator(".outline .clause").first().click();
    await snap("outline-dark");
    await btn("Close outline").click();
    await btn("customers").click();
    await btn("Columns of customers").click();
    await name.waitFor();
    await snap("table");
    await require("./actions.cjs")({ page, btn, snap, operations });
    await btn("Query columns").click();
    await btn("None").click();
    assert.equal(await btn("Open in editor").isDisabled(), true);
    const chooseColumn = (name) =>
      page.getByRole("checkbox", { name, exact: true }).check();
    await chooseColumn("id");
    await chooseColumn("name");
    await page.getByLabel("Find columns").fill("EMAI");
    await chooseColumn("email");
    await page.getByLabel("Find columns").fill("");
    await snap("query-columns-dark");
    await page.keyboard.press("Escape");
    await name.focus();
    await page.keyboard.press("Enter");
    await page.locator("textarea").fill("Olivia Stone");
    await snap("edit");
    await btn("Save change").click();
    await page.getByText("Olivia Stone", { exact: true }).waitFor();
    await btn("Filter and sort table").click();
    await page.getByLabel("Filter column").selectOption({ label: "city" });
    await page.getByLabel("Comparison").selectOption("equals");
    await page.getByLabel("Filter value").fill("Portland");
    await btn("Apply view").click();
    await btn("Clear table view").waitFor();
    await btn("Structure").click();
    await page.getByText("Primary key", { exact: true }).waitFor();
    await btn("Add column").click();
    await page.getByLabel("Column name").fill("customer note");
    await btn("Preview SQL").click();
    await page
      .locator("dialog pre")
      .getByText(/ADD COLUMN/)
      .waitFor();
    await snap("column");
    await btn("Cancel").click();
    assert.equal(await btn("Rename customer note").count(), 0);
    await btn("Add column").click();
    await page.getByLabel("Column name").fill("customer note");
    await btn("Preview SQL").click();
    await btn("Apply change").click();
    await btn("Rename customer note").click();
    await page.getByLabel("New name").fill("memo");
    await btn("Preview SQL").click();
    await btn("Apply change").click();
    await btn("Rename memo").waitFor();
    await snap("structure");
    await btn("Query 1").click();
    await page.locator('aside [title^="customers · "]').click();
    await btn("Rename memo").waitFor();
    // Reusing the table row must never reuse columns across a schema change.
    const columnsButton = btn("Columns of customers");
    assert.equal(await columnsButton.getAttribute("aria-expanded"), "false");
    await columnsButton.click();
    await page
      .locator("aside .field")
      .getByText("memo", { exact: true })
      .waitFor();
    await columnsButton.click();
    await btn("Switch theme").click();
    await btn("Data").click();
    await btn("Clear table view").click();
    await btn("Clear table view").waitFor({ state: "detached" });
    await btn("Query columns").click();
    await btn("None").click();
    await chooseColumn("id");
    await chooseColumn("name");
    await chooseColumn("email");
    const preview = await page.locator("dialog pre").innerText();
    assert.equal(
      preview,
      'select\n  t."id",\n  t."name",\n  t."email"\nfrom "main"."customers" as t\nlimit 100;',
    );
    await snap("query-columns-light");
    await page.setViewportSize({ width: 390, height: 844 });
    await snap("query-columns-mobile");
    await page.setViewportSize({ width: 1380, height: 860 });
    const startDraft = operations.length;
    await btn("Open in editor").click();
    const draft = page.locator(".cm-content");
    assert.equal(await draft.innerText(), preview);
    assert.deepEqual(operations.slice(startDraft), []);
    await draft.focus();
    await page.keyboard.press(nativeWindows ? "Control+Enter" : "Meta+Enter");
    await page
      .locator("tbody")
      .getByText("Olivia Stone", { exact: true })
      .waitFor();
    assert.deepEqual(operations[startDraft], ["query", "sample"]);
    assert.equal(await page.locator("td[data-editable]").count(), 0);
    await snap("column-draft");
    await page.locator(".tabs .current button[aria-label^=Close]").click();
    await btn("Discard draft").click();
    await page.locator('aside [title^="orders · "]').click();
    await require("./actions.cjs").browse({ page, btn, snap });
    await btn("Go to page").click();
    await page.getByLabel("Page number").fill("9999");
    await btn("Go").click();
    await page.getByText(/No rows on that page/).waitFor();
    assert.equal(await page.locator("tbody tr td").first().innerText(), "1");
    await page.getByLabel("Page number").fill("2");
    await snap("page-jump");
    await page.keyboard.press("Enter");
    await page.getByText("Page 2", { exact: true }).waitFor();
    assert.equal(pageRequests.at(-1).after, undefined);
    const anchor = await page
      .locator("tbody tr:last-child td:nth-child(2)")
      .innerText();
    await btn("Next page").click();
    await page.getByText("Page 3", { exact: true }).waitFor();
    assert.deepEqual(pageRequests.at(-1).after, {
      target: '"main"."orders"',
      column: "id",
      value: anchor,
    });
    assert.equal(await page.locator("tbody tr td").first().innerText(), "201");
    await require("./workspace.cjs").table({ page, btn, snap, pageRequests });
    const requestCount = pageRequests.length;
    await btn("Refresh rows").click();
    await btn("Previous page").click({ trial: true });
    assert.equal(pageRequests.length, requestCount + 1);
    assert.equal(pageRequests.at(-1).after.value, anchor);
    await btn("Previous page").click();
    await page.getByText("Page 2", { exact: true }).waitFor();
    assert.equal(pageRequests.at(-1).after, undefined);
    await btn("Close orders").click();
    await btn("New connection").click();
    const provider = (name) =>
      page.locator("dialog").getByRole("button", { name, exact: true });
    await provider("PostgreSQL").click();
    await provider("Amazon RDS").click();
    await page.getByLabel("Endpoint").waitFor();
    await snap("connect");
    await provider("MariaDB").click();
    assert.equal(
      await page.getByLabel("Port", { exact: true }).inputValue(),
      "3306",
    );
    await provider("CockroachDB").click();
    assert.equal(
      await page.getByLabel("Port", { exact: true }).inputValue(),
      "26257",
    );
    await provider("Amazon Aurora MySQL").click();
    await page.getByLabel("Endpoint").waitFor();
    await provider("SQLite").click();
    await provider("In memory").click();
    await provider("Test connection").click();
    await page
      .getByRole("status")
      .getByText(/Connection successful/)
      .or(page.getByText(/Connection successful/))
      .first()
      .waitFor();
    await snap("tested");
    await provider("Local file").click();
    await page.getByLabel("Connection name").fill("Scratch");
    await page.getByLabel("Database file").fill(file);
    await provider("Test connection").click();
    await page.getByRole("alert").waitFor();
    assert.ok(!fs.existsSync(file));
    await btn("Connect").click();
    await page.locator(".target").getByText("SQLite").waitFor();
    const editor = page.locator(".cm-content");
    await editor.click();
    await page.keyboard.insertText(
      "create table notes(id integer primary key, body text); insert into notes values (1,'saved'); select * from notes",
    );
    await page.keyboard.press(nativeWindows ? "Control+Enter" : "Meta+Enter");
    await btn("Run SQL").waitFor();
    await page.getByText(/Current session · main/).waitFor();
    await snap("review");
    await btn("Cancel").click();
    assert.equal(await btn("notes").count(), 0);
    await page.getByRole("button", { name: /^Run query/ }).click();
    await btn("Run SQL").click();
    await page.getByText("saved", { exact: true }).waitFor();
    assert.ok(fs.existsSync(file));
    await editor.fill("delete from notes;\nselect * from notes");
    await page.keyboard.press("Control+End");
    await page.keyboard.press("Shift+Home");
    await page.keyboard.press(nativeWindows ? "Control+Enter" : "Meta+Enter");
    await page.getByText("saved", { exact: true }).waitFor();
    assert.equal(
      await editor.innerText(),
      "delete from notes;\nselect * from notes",
    );
    assert.equal(await page.locator("tbody tr").count(), 1);
    await btn("notes").click();
    await page.getByText("saved", { exact: true }).waitFor();
    const act = async (name, item) => {
      const source = page.locator(".source", {
        has: page.getByRole("button", { name, exact: true }),
      });
      await source.hover();
      await source.getByRole("button", { name: "Connection actions" }).click();
      await page
        .locator("dialog.tab-actions")
        .getByRole("button", { name: item, exact: true })
        .click();
    };
    const beforeDuplicate = operations.length;
    await act("Scratch", "Duplicate connection");
    await btn("Scratch copy").waitFor();
    await act("Scratch copy", "Edit connection");
    await page.getByLabel("Connection name").fill("Local copy");
    await snap("edit-profile");
    await page.setViewportSize({ width: 390, height: 844 });
    await snap("profile-mobile");
    await page.setViewportSize({ width: 1380, height: 860 });
    await btn("Save").click();
    await btn("Local copy").waitFor();
    assert.equal(operations.length, beforeDuplicate);
    await act("Local copy", "Remove connection");
    await btn("Remove").click();
    await btn("Local copy").waitFor({ state: "detached" });
    await page.locator('.tabs [aria-label="New query"]').click();
    await editor.fill("select 123 as retired_fixture");
    await page.keyboard.press(nativeWindows ? "Control+Enter" : "Meta+Enter");
    await btn("Reconnect").waitFor();
    assert.equal(await editor.innerText(), "select 123 as retired_fixture");
    await snap("reconnect-session");
    await btn("Reconnect").click();
    const previousCount = operations.length;
    await page.getByLabel("Database file").fill(file + ".changed");
    await btn("Connect").click();
    await page.getByText(/original connection details/).waitFor();
    assert.equal(operations.length, previousCount);
    await page.getByLabel("Database file").fill(file);
    await btn("Connect").click();
    await btn("notes").waitFor();
    assert.equal(await editor.innerText(), "select 123 as retired_fixture");
    await btn("notes").click();
    await page.getByText("saved", { exact: true }).waitFor();
    await act("Scratch", "Disconnect");
    await page
      .locator("dialog")
      .getByText("Disconnect", { exact: true })
      .last()
      .click();
    // One click reconnects a saved connection without the dialog.
    const beforeClick = operations.length;
    await btn("Scratch").click();
    await btn("notes").click();
    assert.ok(
      operations.slice(beforeClick).some(([op]) => op === "open"),
      "Clicking a disconnected connection should open it",
    );
    assert.equal(await page.locator("dialog.connect").count(), 0);
    await page.getByText("saved", { exact: true }).waitFor();
    await btn("Query 1").click();
    await btn("SQL files").click();
    await snap("files");
    const mod = nativeWindows ? "Control" : "Meta";
    await btn("Open script…").click();
    await btn("SQL outline").click();
    await btn("Select statement at line 2").click();
    await page.keyboard.press(mod + "+Enter");
    await page.locator("tbody").getByText("314159").waitFor();
    await btn("Close windows.sql").click();
    await btn("Query 1").click();
    const clause = (label) =>
      page.locator(".outline").getByTitle(label, { exact: true });
    const script = [
      "select id, name, city",
      "from customers",
      "where id = 1;",
      "",
      "update customers set city = city where id = 1;",
      "",
      "select 987654 as marker;",
    ].join("\n");
    await editor.fill(script);
    await btn("SQL outline").click();
    await clause("From customers").click();
    await page.keyboard.press(mod + "+Shift+Enter");
    await page.locator("tbody").getByText("Olivia Stone").waitFor();
    assert.equal(await page.locator("tbody tr").count(), 1);
    await btn("Run options").click();
    await snap("run-options");
    await btn("Explain plan").click();
    await page.getByText("Query plan", { exact: true }).waitFor();
    await page
      .locator("tbody")
      .getByText(/SEARCH customers/i)
      .waitFor();
    assert.equal(await page.locator("td[data-editable]").count(), 0);
    await snap("plan");
    await btn("Select statement at line 5").click();
    await page.locator(".editor").evaluate((el) => (el.style.height = "105px"));
    await btn("Run options").click();
    await btn("Explain plan").click();
    await page
      .locator(".editor")
      .evaluate((el) => el.style.removeProperty("height"));
    await page.getByText(/Choose one plain SELECT/).waitFor();
    await page.locator("dialog footer button").click();
    await clause("Update customers").click();
    await page.keyboard.press(mod + "+Shift+Enter");
    // Run current skips the review dialog and executes the statement directly.
    await page
      .getByText(/1 row affected/)
      .first()
      .waitFor();
    assert.equal(await page.locator("dialog[open]").count(), 0);
    await snap("current-run");
    await btn("Filter outline").click();
    await page.getByLabel("Filter outline").fill("marker");
    await page.keyboard.press(mod + "+Enter");
    assert.equal(await page.locator("dialog").count(), 0);
    assert.equal(await page.locator(".statement").count(), 1);
    await btn("Select statement at line 7").click();
    await page.keyboard.press(mod + "+Enter");
    await page.locator("tbody").getByText("987654").waitFor();
    await btn("Clear outline filter").click();
    await btn("Run options").click();
    await btn("Run entire script").click();
    await page.getByText("Entire editor", { exact: true }).waitFor();
    assert.equal(await page.locator("dialog pre").innerText(), script);
    await btn("Cancel").click();
    await btn("Close outline").click();
    await editor.fill(
      "select count(*) from orders a, orders b, orders c, orders d, orders e",
    );
    await page.keyboard.press(mod + "+Enter");
    await btn("Cancel query").waitFor();
    await snap("cancel-query");
    await page.keyboard.press(mod + "+.");
    await page
      .locator(".grid .error")
      .filter({ hasText: /interrupt|cancel/i })
      .waitFor();
    await btn("Query history").first().click();
    await page.getByLabel("Filter by status").selectOption("Cancelled");
    const cancelled = page.locator(".history-item");
    assert.equal(await cancelled.count(), 1);
    assert.match(await cancelled.innerText(), /orders/);
    await page.keyboard.press("Escape");
    await editor.fill("select 73519");
    await page.keyboard.press(mod + "+Enter");
    await page.locator("tbody").getByText("73519").waitFor();
    await editor.fill("SELECT id FROM customers");
    await btn("Format SQL").click();
    assert.match(await editor.innerText(), /select\s+id\s+from\s+customers/);
    // Type it like a user: fill() swaps the editor's DOM in one step, and a
    // key pressed right after can merge into that edit, which never opens
    // completion. On macOS CI the popup still intermittently never shows
    // for one attempt, so retype a few times before failing.
    const memo = page
      .locator(".cm-tooltip-autocomplete")
      .getByText("memo", { exact: true });
    for (let attempt = 1; ; attempt++) {
      await editor.fill("");
      await page.keyboard.type("select customers.");
      try {
        await memo.waitFor({ timeout: 4000 });
        break;
      } catch (e) {
        if (attempt === 3) throw e;
      }
    }
    await snap("completion");
    await page.keyboard.press("Escape");
    await editor.fill(
      "select id, status from orders where status = 'delivered' order by id limit 101",
    );
    await page.keyboard.press(nativeWindows ? "Control+Enter" : "Meta+Enter");
    await btn("Next page").waitFor();
    await btn("Filter rows").click();
    await page.getByLabel("Filter rows").fill("delivered");
    await btn("Next page").click();
    await page.getByText("delivered", { exact: true }).click();
    await page.getByRole("textbox", { name: "Edit status" }).fill("processing");
    await page.keyboard.press("Enter");
    await page.getByText("Saved · Rerun to refresh").waitFor();
    assert.equal(await page.locator("tbody tr").count(), 100);
    await btn("Clear filter").click();
    await editor.fill("select * from orders cross join categories limit 1001");
    await page.keyboard.press(nativeWindows ? "Control+Enter" : "Meta+Enter");
    await btn("Next page").waitFor();
    assert.equal(await page.locator("tbody tr").count(), 100);
    await btn("Next page").click();
    assert.equal(await page.locator("tbody tr td").first().innerText(), "101");
    await snap("pages");
    const jumps = operations.length;
    await btn("Go to page").click();
    await page.getByLabel("Page number").fill("1");
    await btn("Go").click();
    assert.equal(await page.locator("tbody tr td").first().innerText(), "1");
    assert.equal(operations.length, jumps);
    await btn("Filter rows").click();
    await page.getByLabel("Filter rows").fill("nonexistent-search");
    await page.getByText("No matching rows").waitFor();
    await btn("Clear filter").last().click(); // the empty state offers its own button
    assert.equal(await page.locator("tbody tr td").first().innerText(), "1");
    await editor.fill("select * from nowhere");
    await page.keyboard.press(nativeWindows ? "Control+Enter" : "Meta+Enter");
    await page
      .getByRole("alert")
      .getByText(/no such table/)
      .waitFor();
    await editor.fill(
      "select id, name, email, city, status, orders, joined_at\nfrom customers\norder by id;",
    );
    await page.keyboard.press(nativeWindows ? "Control+Enter" : "Meta+Enter");
    await page.getByText("Olivia Stone", { exact: true }).waitFor();
    await require("./relation-menu.cjs").drafts({
      page,
      btn,
      snap,
      operations,
    });
    await btn("Query 1").click();
    await btn("Close Query 1").click();
    await btn("Discard draft").waitFor();
    await btn("Cancel").click();
    await btn("Hide sidebar").click();
    await page.setViewportSize({ width: 390, height: 844 });
    await checkInset(".tabs > button");
    await snap("mobile");
    await require("./workspace.cjs").drawer({ page, btn });
    await btn("SQL outline").click();
    await snap("outline-mobile");
    await clause("From customers").click();
    assert.equal(await page.locator(".outline").count(), 0);
    await snap("mobile-highlight");
    await require("./panes.cjs").touch({ page, btn });
    await btn("Show sidebar").click();
    await snap("mobile-sidebar");
    assert.equal(
      await btn("Connection actions")
        .first()
        .evaluate((el) => getComputedStyle(el).opacity),
      "1",
    );
    await btn("New connection").click();
    await page
      .locator('select[aria-label="Database engine"]')
      .selectOption("Amazon Aurora PostgreSQL");
    await snap("mobile-connect");
    await page.setViewportSize({ width: 1240, height: 800 });
    await page.evaluate((moved) => {
      // Opening everything at launch has its own journey: keep-connected-ui.cjs.
      const prefs = JSON.parse(localStorage.getItem("preferences") || "{}");
      localStorage.setItem(
        "preferences",
        JSON.stringify({ ...prefs, autoConnect: false }),
      );
      const saved = JSON.parse(localStorage.getItem("profiles"));
      localStorage.setItem(
        "profiles",
        JSON.stringify([
          null,
          ...saved,
          {
            id: "db-remote",
            engine: "PostgreSQL",
            name: "Offline profile",
            host: "db.invalid",
            user: "demo",
            port: 5432,
            database: "demo",
            tables: [["stale", "table"]],
          },
          { id: "db-moved", engine: "SQLite", name: "Moved file", path: moved },
        ]),
      );
    }, moved);
    const before = operations.length;
    const drafts = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("session")).tabs.map((t) => t.title),
    );
    assert.ok(drafts.length > 0);
    await page.reload();
    await btn("Offline profile").waitFor();
    assert.equal(await btn("stale").count(), 0);
    assert.deepEqual(operations.slice(before), boot);
    // Query tabs and history come back after a restart.
    for (const title of drafts)
      await page
        .locator(".tabs .strip button[aria-pressed]")
        .getByText(title, { exact: true })
        .first()
        .waitFor();
    await btn("Query history").first().click();
    assert.equal(
      await page.getByText("Run a query to see it here.").count(),
      0,
    );
    await btn("Close").click();
    // A failed one-click connect falls back to the dialog with the reason.
    await btn("Moved file").click();
    await page
      .locator("dialog.connect [role=alert]")
      .getByText(/Cannot reopen this SQLite file/)
      .waitFor();
    await btn("Close").click();
    await btn("Scratch").click();
    await btn("notes").click();
    await page.getByText("saved", { exact: true }).waitFor();
    if (!nativeWindows) {
      // Smoke-test the Windows UI branch without claiming a WebView2 run.
      await page.addInitScript(() =>
        Object.defineProperty(navigator, "platform", { value: "Win32" }),
      );
      await page.setViewportSize({ width: 1240, height: 800 });
      await page.reload();
      await page
        .locator("kbd")
        .getByText(/Ctrl/)
        .or(page.getByText(/Ctrl ↵/))
        .first()
        .waitFor();
      assert.ok(
        (await page.locator("aside header svg").first().boundingBox()).x < 50,
      );
      await page.locator(".cm-content").fill("select 776655 as smoke_test");
      await page.keyboard.press("Control+Enter");
      await page
        .locator("tbody")
        .getByText("776655", { exact: true })
        .waitFor();
      await btn("About and updates").click();
      await page.getByText(/Windows App Installer/).waitFor();
      assert.equal(await btn("Check local update").count(), 0);
      await snap("windows-ui");
    }
    assert.deepEqual(unexpected, []);
    console.log(
      "Offline launch, disconnected restore, session reset and SQLite persistence passed",
    );
    assert.deepEqual(errors, []);
    console.log(
      "SQL, selection, schema, edit, connections, updates and platform UI passed",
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
  .finally(() => {
    db.stdin.end();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
