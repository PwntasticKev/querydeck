const assert = require("node:assert/strict");
module.exports = async function actions({ page, btn, snap, operations }) {
  const preview = async () => {
    await btn("Preview SQL").click();
    await page.locator("dialog pre").first().waitFor();
  };
  const count = () => operations.filter(([op]) => op === "applyrow").length;
  await btn("Insert row").focus();
  await page.keyboard.press("Enter");
  await page.getByLabel("Mode for name").selectOption("value");
  await page.getByLabel("Value for name").fill("Test O'Connor");
  await preview();
  assert.equal(count(), 0);
  await snap("insert-review");
  await btn("Confirm insert").click();
  const name = page.getByText("Test O'Connor", { exact: true });
  await name.waitFor();
  const action = (cell) =>
    cell.locator("..").getByRole("button", { name: /Select row/ });
  await name.click();
  assert.equal(await name.locator("..").getAttribute("aria-selected"), "true");
  assert.equal(await page.locator("dialog[open], .cell-input").count(), 0);
  await name.dblclick();
  await page.locator(".cell-input").waitFor();
  await page.keyboard.press("Escape");
  await action(name).click();
  await page.keyboard.press("Space");
  assert.equal(await page.locator("dialog[open]").count(), 0);
  await action(name).evaluate((el) => {
    const clipboardData = new DataTransfer();
    for (const type of ["copy", "paste"])
      el.dispatchEvent(
        new ClipboardEvent(type, {
          clipboardData,
          bubbles: true,
          cancelable: true,
        }),
      );
  });
  assert.equal(
    await page.getByLabel("Value for name").inputValue(),
    "Test O'Connor",
  );
  assert.equal(await page.getByLabel("Mode for id").inputValue(), "default");
  await btn("Cancel").click();
  assert.equal(count(), 1);
  await name.click({ button: "right" });
  await btn("Duplicate row").click();
  await page.getByLabel("Mode for name").selectOption("value");
  await page.getByLabel("Value for name").fill("Second copy");
  await snap("duplicate-dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await snap("duplicate-mobile");
  await page.setViewportSize({ width: 1380, height: 860 });
  await preview();
  await btn("Confirm duplicate").click();
  const copy = page.getByText("Second copy", { exact: true });
  await copy.waitFor();
  for (const cell of [copy, name]) {
    await action(cell).click({ button: "right" });
    await btn("Delete row").click();
    await preview();
    if (cell === copy) await snap("delete-review");
    const before = count();
    await btn("Cancel").click();
    assert.equal(count(), before);
    await action(cell).click({ button: "right" });
    await btn("Delete row").click();
    await preview();
    await btn("Confirm delete").click();
    await cell.waitFor({ state: "detached" });
  }
  assert.equal(count(), 4);
};
module.exports.browse = async ({ page, btn, snap }) => {
  await btn("Filter and sort table").click();
  await page.getByLabel("Filter column").selectOption({ label: "id" });
  await page.getByLabel("Comparison").selectOption("equals");
  await page.getByLabel("Filter value").fill("201");
  await page.getByLabel("Sort column").selectOption({ label: "id" });
  await page.getByLabel("Direction").selectOption("desc");
  await snap("browse-light");
  await btn("Apply view").click();
  const first = page.locator("tbody tr td:nth-child(2)").first();
  await page.waitForFunction(
    () =>
      document.querySelector("tbody tr td:nth-child(2)")?.innerText === "201",
  );
  assert.equal(await page.locator("tbody tr").count(), 1);
  await btn("Filter and sort table").click();
  await page.getByLabel("Filter column").selectOption("");
  await btn("Apply view").click();
  await btn("Next page").click();
  await page.getByText("Page 2", { exact: true }).waitFor();
  const n = Number(await first.innerText());
  assert.ok(n >= 101);
  await snap("sorted-table");
  await btn("Clear table view").click();
  await page.getByText("Page 1", { exact: true }).waitFor();
  assert.equal(await first.innerText(), "1");
};
