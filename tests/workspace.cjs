const assert = require("node:assert/strict");

exports.editor = async ({ page, btn, snap, mod }) => {
  const editor = page.locator(".cm-content");
  const newTab = page.locator('.tabs [aria-label="New query"]');
  await newTab.click();
  await editor.fill(
    "select 111 as first_value;\nselect 222 as selected_value;",
  );
  await btn("SQL outline").click();
  await btn("Select statement at line 2").click();
  await btn("Query 1").click();
  await btn("Query 2").click();
  await page.getByRole("button", { name: /^Run selection/ }).click();
  await page.waitForSelector("tbody tr,dialog");
  assert.equal(
    await page.locator("dialog").count(),
    0,
    "The selected statement was lost across a tab switch",
  );
  await page.locator("tbody").getByText("222").waitFor();
  await snap("workspace-selection");
  if (await btn("Close outline").count()) await btn("Close outline").click();
  await editor.focus();
  await page.keyboard.press("Control+End");
  await page.keyboard.insertText(" extra");
  await btn("Query 1").click();
  await btn("Query 2").click();
  await editor.focus();
  await page.keyboard.press(mod + "+z");
  await page.waitForFunction(
    () => !document.querySelector(".cm-content").innerText.includes("extra"),
  );
  assert.match(await editor.innerText(), /selected_value/);
  await page.keyboard.press(mod + "+w");
  await btn("Discard draft").click();
  await page.keyboard.press(mod + "+t");
  await page.waitForFunction(
    () => document.querySelector(".cm-content")?.innerText.trim() === "",
  );
  await page.keyboard.press(mod + "+1");
  assert.equal(await btn("Query 1").getAttribute("aria-pressed"), "true");
  await page.keyboard.press(mod + "+2");
  await page.keyboard.press(mod + "+w");
  assert.equal(await btn("Query 1").getAttribute("aria-pressed"), "true");
};
exports.drawer = async ({ page, btn }) => {
  await btn("Show sidebar").click();
  const search = page.getByLabel("Find tables");
  assert.equal(
    await search.evaluate((e) => document.activeElement === e),
    true,
  );
  assert.equal(await page.locator("main").evaluate((m) => m.inert), true);
  await page.keyboard.press("Escape");
  await btn("Show sidebar").waitFor();
  assert.ok(
    await btn("Show sidebar").evaluate((e) => document.activeElement === e),
  );
  await btn("Show sidebar").click();
  await page.locator('aside [title="customers"]').click();
  await btn("Show sidebar").waitFor();
  assert.ok(
    await btn("Show sidebar").evaluate((e) => document.activeElement === e),
  );
  await btn("Query 1").click();
};
exports.table = async ({ page, btn, snap, pageRequests }) => {
  const same = pageRequests.length;
  await page.locator('aside [title="orders"]').click();
  assert.equal(pageRequests.length, same);
  await btn("Filter rows").click();
  await page.getByLabel("Filter rows").fill("delivered");
  await page.locator("th button").filter({ hasText: "id" }).first().click();
  await btn("Query 1").click();
  await page.keyboard.press("End");
  await page.locator(".strip .current button").first().waitFor();
  assert.ok(
    await page
      .locator(".strip .current button")
      .first()
      .evaluate((el) => document.activeElement === el),
  );
  await btn("Next page").click({ trial: true });
  assert.equal(pageRequests.at(-1).offset, 200);
  assert.equal(await page.getByLabel("Filter rows").inputValue(), "delivered");
  assert.ok(
    await page.locator("th button").first().locator(".lucide-arrow-up").count(),
  );
  await btn("Next page").click();
  await page.getByText("Page 4", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("Filter rows").inputValue(), "delivered");
  await btn("Previous page").click();
  await page.getByText("Page 3", { exact: true }).waitFor();
  await btn("Clear filter").click();
  await btn("Switch theme").click();
  await snap("workspace-table-dark");
  await btn("Export CSV").click();
  await snap("export-dark");
  await page.keyboard.press("Escape");
  await btn("Switch theme").click();
  await snap("workspace-table-light");
  await btn("Export CSV").click();
  await btn("Export table").waitFor();
  await snap("export-table");
  await btn("Export table").click();
  await btn("Export table").waitFor({ state: "detached" });
  await page.setViewportSize({ width: 390, height: 844 });
  const glyph = await btn("Export CSV").locator("svg").boundingBox();
  assert.ok(
    glyph && glyph.x + glyph.width <= 390,
    "Export icon must be visible on mobile",
  );
  await btn("Export CSV").click();
  await snap("export-mobile");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1380, height: 860 });
  await btn("Previous page").click();
  await page.getByText("Page 2", { exact: true }).waitFor();
  await btn("Next page").click();
  await page.getByText("Page 3", { exact: true }).waitFor();
};
