const assert = require("node:assert/strict");
module.exports = async ({ page, btn, snap, operations }) => {
  const table = page.locator('aside [title^="orders · "]');
  const menu = page.locator("dialog.relation-menu");
  const show = async () => {
    await table.click({ button: "right" });
    await menu.waitFor();
  };
  const choose = async (name) => {
    await show();
    await menu.getByRole("button", { name, exact: true }).click();
  };
  await show();
  await snap("table-menu-light");
  await page.keyboard.press("Escape");
  await choose("Pin");
  await page.locator(".relation .lucide-pin").waitFor();
  assert.equal(
    await page.locator(".relation [title]").first().getAttribute("title"),
    "orders · Drag into the editor to insert its name",
  );
  await choose("Unpin");
  await choose("Generate Java class");
  await page
    .locator("dialog pre")
    .getByText(/public class Orders/)
    .waitFor();
  await snap("java-class");
  await btn("Close").click();
  for (const selector of [
    ".cm-content",
    ".tools",
    ".tabs",
    ".grid footer",
    "aside header",
  ]) {
    assert.equal(
      await page
        .locator(selector)
        .first()
        .evaluate((el) =>
          el.dispatchEvent(
            new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
          ),
        ),
      false,
    );
    // Some areas now open their own menu; close it before the next check.
    await page.keyboard.press("Escape");
  }
  await btn("Switch theme").click();
  await show();
  await snap("table-menu-dark");
  await page.keyboard.press("Escape");
  await btn("Switch theme").click();
  await page.setViewportSize({ width: 390, height: 844 });
  await btn("Show sidebar").click();
  await show();
  await snap("table-menu-mobile");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1380, height: 860 });
};

module.exports.drafts = async ({ page, btn, snap, operations }) => {
  const menu = page.locator("dialog.relation-menu");
  const choose = async (name) => {
    await page.locator('aside [title^="orders · "]').click({ button: "right" });
    await menu.getByRole("button", { name, exact: true }).click();
    await menu.waitFor({ state: "detached" });
  };
  const start = operations.length;
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        async write(items) {
          window.copiedText = await (
            await items[0].getType("text/plain")
          ).text();
        },
        async writeText(text) {
          window.copiedText = text;
        },
      },
    });
  });
  for (const [label, pattern] of [
    ["Copy name", /^orders$/],
    ["Copy table structure", /^CREATE TABLE orders/],
    ["Copy structure and data", /INSERT INTO "main"."orders"/],
  ]) {
    await choose(label);
    assert.match(await page.evaluate(() => window.copiedText), pattern);
  }
  await choose("Export as SQL…");
  await choose("Export data…");
  await btn("Export table").click();
  await btn("Export table").waitFor({ state: "detached" });
  assert.ok(operations.slice(start).some(([op]) => op === "exporttable"));
  assert.ok(operations.slice(start).some(([op]) => op === "savescript"));
  await choose("Edit table…");
  await page.getByLabel("Column to rename").selectOption("1");
  await snap("edit-table");
  await btn("Rename column").click();
  await page.getByLabel("New name").waitFor();
  await btn("Cancel").click();
  await choose("Import data…");
  await snap("import-table");
  await page.getByLabel("Choose CSV or SQL file").setInputFiles({
    name: "orders.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("id,status\n7000,shipped"),
  });
  const editor = page.locator(".cm-content");
  await editor.getByText(/INSERT INTO/).waitFor();
  for (const [label, sql] of [
    ["Edit query", 'select * from "main"."orders" limit 100;'],
    ["Truncate table…", 'DELETE FROM "main"."orders";'],
    ["Delete table…", 'DROP TABLE "main"."orders";'],
  ]) {
    await choose(label);
    await page.waitForFunction(
      (text) => document.querySelector(".cm-content")?.innerText === text,
      sql,
    );
  }
  await page.locator(".tools .primary").first().click();
  await page
    .locator("dialog pre")
    .getByText(/DROP TABLE/)
    .waitFor();
  await snap("drop-review");
  await btn("Cancel").click();
  assert.equal(
    operations.slice(start).some(([op]) => op === "query"),
    false,
  );
};
