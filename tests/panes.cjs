const assert = require("node:assert/strict");

module.exports = async ({ page, btn, snap }) => {
  const { width, height } = page.viewportSize();
  const separator = (name) =>
    page.getByRole("separator", { name: "Resize " + name });
  async function drag(name, target) {
    const box = await separator(name).boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(target.x ?? x, target.y ?? y, { steps: 6 });
    await page.mouse.up();
  }

  const split = "query and results";
  const editor = page.locator(".editor");
  const original = await editor.boundingBox();
  await drag(split, { y: 2 });
  await btn("Show query").waitFor();
  assert.equal(await editor.isVisible(), false);
  await snap("collapsed-query");
  await btn("Show query").click();
  assert.equal((await editor.boundingBox()).height, original.height);
  await drag(split, { y: height - 2 });
  await btn("Show results").waitFor();
  assert.equal(await page.locator(".grid").isVisible(), false);
  await snap("collapsed-results");
  await btn("Show results").press("Enter");
  await page.locator(".grid").waitFor();
  await separator(split).press("Home");
  await btn("Show query").press("Enter");
  await separator(split).press("End");
  await btn("Show results").press("Enter");

  await drag("sidebar", { x: 350 });
  assert.ok((await page.locator("aside").boundingBox()).width > 330);
  await btn("SQL outline").click();
  await drag("outline", { x: width - 400 });
  assert.ok((await page.locator(".outline").boundingBox()).width > 380);
  await snap("resized-sides");
  await drag("outline", { x: width - 2 });
  await page.locator(".outline").waitFor({ state: "hidden" });
  await drag("sidebar", { x: 2 });
  await btn("Show sidebar").click();
  await page.locator("aside").waitFor();
};

module.exports.touch = async ({ page, btn }) => {
  const cdp = await page.context().newCDPSession(page);
  async function swipe(name, end) {
    const handle = page.getByRole("separator", { name: "Resize " + name });
    const { x, y, width, height } = await handle.boundingBox();
    const point = { x: x + width / 2, y: y + height / 2 };
    for (const [type, touchPoints] of [
      ["touchStart", [point]],
      ["touchMove", [{ ...point, ...end }]],
      ["touchEnd", []],
    ])
      await cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
  }
  try {
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
    await swipe("query and results", { y: 840 });
    await btn("Show results").click();
    await btn("SQL outline").click();
    await swipe("outline", { x: 388 });
    await page.locator(".outline").waitFor({ state: "hidden" });
    await btn("Show sidebar").click();
    await swipe("sidebar", { x: 2 });
    await btn("Show sidebar").waitFor();
  } finally {
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await cdp.detach();
  }
};
