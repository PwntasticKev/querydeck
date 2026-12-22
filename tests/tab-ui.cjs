const assert = require("node:assert/strict");
module.exports = async function exerciseTabs({
  page,
  btn,
  snap,
  operations,
  mod,
}) {
  const strip = page.locator(".strip");
  const labels = strip.locator("button[aria-pressed]");
  const order = () =>
    labels.evaluateAll((nodes) => nodes.map((n) => n.ariaLabel));
  const active = () =>
    strip.locator(".current button:first-child").getAttribute("aria-label");
  const before = operations.length;
  const [first, second] = await order();
  const drag = async (cancel) => {
    const a = await labels.first().boundingBox(),
      b = await labels.last().boundingBox();
    await page.mouse.move(a.x + 30, a.y + 15);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width - 4, b.y + 16, { steps: 10 });
    await page.locator(".tab-bubble").waitFor();
    if (cancel) await page.keyboard.press("Escape");
    else await page.screenshot({ path: "screenshots/tab-drag.png" });
    await page.mouse.up();
    await page.locator(".tab-bubble").waitFor({ state: "detached" });
  };
  await drag(true);
  assert.deepEqual(await order(), [first, second]);
  await drag(false);
  assert.deepEqual(await order(), [second, first]);
  assert.equal(await active(), second);
  await labels.last().focus();
  await page.keyboard.press("Shift+ArrowLeft");
  assert.deepEqual(await order(), [first, second]);
  assert.equal(await active(), second);
  await labels.first().click({ button: "right" });
  await btn("Duplicate query").click();
  assert.equal(
    await page.locator(".cm-content").innerText(),
    "select 'storefront draft' as kept",
  );
  await page.locator(".connection-text").getByText("Storefront").waitFor();
  await strip
    .locator(".current button:first-child")
    .click({ button: "middle" });
  await btn("Discard draft").click();
  await btn(second).click();
  assert.deepEqual(await order(), [first, second]);
  await labels.first().click({ button: "right" });
  await btn("Rename tab").click();
  await page.getByLabel("Tab name").fill("Customer lookup");
  await page.keyboard.press("Enter");
  await btn("Customer lookup").waitFor();
  await labels.first().click({ button: "right" });
  await btn("Duplicate query").waitFor();
  await snap("tab-menu");
  await page.keyboard.press("Escape");
  await page.locator(".cm-content").focus();
  await page.keyboard.press(mod + "+Shift+o");
  await page.getByLabel("Find open tabs").waitFor();
  await snap("tabs-light");
  await page.getByLabel("Find open tabs").fill("customer");
  await page.keyboard.press("Enter");
  assert.equal(await active(), "Customer lookup");
  await btn("Customer lookup").press("F2");
  await page.getByLabel("Tab name").fill(first);
  await page.keyboard.press("Enter");
  await btn(second).click();
  assert.deepEqual(
    operations
      .slice(before)
      .filter(([op]) => ["query", "dragWindow", "zoomWindow"].includes(op)),
    [],
  );
};

module.exports.overflow = async ({ page, btn, snap, operations }) => {
  const before = operations.length;
  await btn("Storefront").click();
  for (const table of [
    "customers",
    "products",
    "orders",
    "inventory",
    "shipments",
    "categories",
    "suppliers",
  ]) {
    await page.locator('aside [title^="' + table + ' · "]').click();
    await page.locator("tbody tr").first().waitFor();
  }
  const strip = page.locator(".strip");
  await btn("Open tabs").click();
  await page.keyboard.press("ArrowUp");
  await snap("tabs-dark");
  await page.keyboard.press("Enter");
  await strip.locator(".current").getByText("categories").waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await btn("Open tabs").click();
  await snap("tabs-mobile");
  await page.getByLabel("Find open tabs").fill("customers");
  await page.keyboard.press("Enter");
  await strip.locator(".current").getByText("customers").waitFor();
  await page.locator("tbody tr").first().waitFor();
  await snap("tabs-compact");
  const bar = await strip.boundingBox();
  assert.ok(await strip.evaluate((n) => n.scrollWidth > n.clientWidth));
  const current = strip.locator(".current button:first-child");
  const rect = await current.boundingBox();
  await page.mouse.move(rect.x + 25, rect.y + 12);
  await page.mouse.down();
  await page.mouse.move(bar.x + bar.width - 3, bar.y + 15, { steps: 8 });
  await page.waitForFunction(() => {
    const n = document.querySelector(".strip");
    return n.scrollLeft + n.clientWidth >= n.scrollWidth - 1;
  });
  await page.mouse.up();
  await strip
    .locator("div:last-child.current")
    .getByText("customers")
    .waitFor();
  await page.setViewportSize({ width: 1380, height: 860 });
  await btn("Switch theme").click();
  await strip.getByText("orders", { exact: true }).click({ button: "right" });
  await btn("Close tabs to the right").waitFor();
  await snap("table-tabs");
  await page.keyboard.press("Escape");
  await strip
    .locator("div:last-child.current button:first-child")
    .click({ button: "right" });
  await page.keyboard.press("Escape");
  await current.press("Shift+ArrowLeft");
  await strip.locator("div:nth-last-child(2).current").waitFor();
  const moving = await strip
    .locator(".current button:first-child")
    .boundingBox();
  const target = await strip
    .getByText("shipments", { exact: true })
    .boundingBox();
  await page.mouse.move(moving.x + 30, moving.y + 14);
  await page.mouse.down();
  await page.mouse.move(target.x, target.y + 8, { steps: 8 });
  await page.screenshot({ path: "screenshots/reorder-light.png" });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await strip
    .locator("div:nth-last-child(2).current")
    .getByText("customers")
    .waitFor();

  const dialog = page.locator("dialog");
  const action = async (name, label) => {
    await strip.getByText(name, { exact: true }).click({ button: "right" });
    await dialog.getByRole("button", { name: label, exact: true }).click();
  };
  const count = () => strip.locator("> div").count();
  const total = await count();
  await action("orders", "Pin tab");
  await action("orders", "Close tabs to the right");
  assert.ok((await count()) < total);
  await strip.locator(".current").getByText("orders").waitFor();
  await page.locator("tbody tr").first().waitFor();
  const left = await count();
  await action("orders", "Close tabs to the left");
  await dialog.locator(".closing-list").waitFor();
  assert.match(await dialog.innerText(), /Scratch/);
  assert.match(await dialog.innerText(), /Storefront/);
  await snap("bulk-confirm");
  await btn("Cancel").click();
  assert.equal(await count(), left);
  await btn("Switch theme").click();
  await strip.getByText("orders", { exact: true }).click({ button: "right" });
  await page.keyboard.press("End");
  assert.equal(
    await page.evaluate(() => document.activeElement.innerText),
    "Reopen closed tab",
  );
  await snap("bulk-dark");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  await strip.getByText("orders", { exact: true }).click({ button: "right" });
  await snap("bulk-mobile");
  await btn("Close all tabs").click();
  await dialog.locator("button.primary").click();
  assert.equal(await count(), 1);
  await page.setViewportSize({ width: 1380, height: 860 });
  await btn("Scratch").click({ button: "right" });
  await snap("connection-actions");
  await dialog.getByRole("button", { name: "New query", exact: true }).click();
  await page.locator(".working").getByText("Scratch").waitFor();
  await action("orders", "Unpin tab");
  await strip.locator(".current button:first-child").click({ button: "right" });
  await btn("Close all tabs").click();
  assert.equal(await count(), 0);
  await page.locator(".empty button.primary").click();
  await strip.locator('.current [aria-description="Scratch"]').waitFor();
  assert.equal(await count(), 1);
  assert.deepEqual(
    operations
      .slice(before)
      .filter(([op]) => ["query", "dragWindow", "zoomWindow"].includes(op)),
    [],
  );
};
