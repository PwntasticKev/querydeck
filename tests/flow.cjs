const assert = require("node:assert/strict");
module.exports = async ({ page, btn, snap, operations, mod, editor }) => {
  const side = page.locator("aside");
  const menu = page.locator("dialog");
  await side.locator(".working").waitFor();
  await editor.fill("select 12345;    \nselect 67890;");
  await page.keyboard.press(mod === "Meta" ? "Meta+ArrowUp" : "Control+Home");
  await page.keyboard.press("End");
  await page.keyboard.press(mod + "+Shift+Enter");
  await page.locator("tbody").getByText("12345").waitFor();
  await page.keyboard.press(mod + "+Shift+f");
  const search = page.getByLabel("Find tables");
  await page.waitForFunction(
    () => document.activeElement?.ariaLabel === "Find tables",
  );
  await search.fill("order items");
  await side.locator('[title^="order_items · "]').waitFor();
  await page.keyboard.press("Enter");
  await page.locator(".strip .current").getByText("order_items").waitFor();
  await btn("Clear").click();
  const customers = side.locator('[title^="customers · "]');
  await customers.click({ button: "right" });
  await menu.getByText("Open structure").waitFor();
  await snap("flow-menu");
  await btn("Open structure").click();
  await btn("Rename email").waitFor();
  await snap("flow-structure");
  await btn("Add column at end").click();
  await page.getByLabel("Column name").fill("test_field");
  await btn("Preview SQL").click();
  await menu.locator("pre").waitFor();
  await page.mouse.click(3, 3);
  await menu.waitFor({ state: "detached" });
  assert.equal(operations.filter(([op]) => op === "applycolumn").length, 0);
  await customers.click({ button: "right" });
  await btn("Open data").click();
  await page.locator("tbody").getByText("Olivia Bennett").waitFor();
  await customers.click({ button: "right" });
  await menu.getByText("Query columns").click();
  await btn("Open in editor").waitFor();
  await page.mouse.click(2, 3);
  await page.keyboard.press(mod + "+Shift+n");
  const height = async () => Math.round((await menu.boundingBox()).height);
  const size = await height();
  for (const engine of ["PostgreSQL", "MySQL", "SQLite"]) {
    await menu.getByRole("button", { name: engine, exact: true }).click();
    assert.equal(await height(), size);
  }
  await snap("flow-connect");
  await page.mouse.click(2, 3);
  await menu.waitFor({ state: "detached" });
  await btn("Switch theme").click();
  await customers.click({ button: "right" });
  await btn("Open structure").click();
  await btn("Rename email").waitFor();
  await snap("flow-dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await btn("Show sidebar").click();
  await customers.click({ button: "right" });
  await btn("Open structure").waitFor();
  await snap("flow-mobile");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1380, height: 860 });
  await btn("Update to 0.5.0").click();
  await menu.getByText("Install on quit").waitFor();
  await snap("flow-update");
  await page.mouse.click(3, 3);
  assert.equal(
    operations.some(([op]) => op === "applyupdate"),
    false,
  );
};
