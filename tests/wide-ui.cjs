// Wide results mount only the columns near the viewport. This journey guards
// the mounted-cell count and render work, which do not depend on machine
// speed, and checks that everything reaching past the viewport still works.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const openWide = require("./wide-page.cjs");
const COLUMNS = 120;
const mod = process.platform === "darwin" ? "Meta" : "Control";

const mounted = (page) => page.locator("tbody td:not(.column-gap)").count();
const at = (page, row, column) =>
  page
    .locator("tbody tr")
    .nth(row)
    .locator(`[aria-colindex="${column + 2}"]`);
const focused = (page) =>
  page.evaluate(() => {
    const cell = document.activeElement.closest("tbody td");
    return (
      cell && [
        cell.parentElement.sectionRowIndex,
        Number(cell.getAttribute("aria-colindex")) - 2,
      ]
    );
  });
// The cell is on screen, clear of the sticky header and row numbers.
const visible = (page) =>
  page.evaluate(() => {
    const cell = document.activeElement.getBoundingClientRect();
    const box = document.querySelector(".scroll").getBoundingClientRect();
    return cell.left >= box.left + 40 && cell.right <= box.right + 1;
  });
const settle = (page) =>
  page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      ),
  );
async function scrollTo(page, left) {
  await page
    .locator(".scroll")
    .evaluate((node, left) => node.scrollTo({ left }), left);
  await settle(page);
}
const copied = (page) =>
  page.evaluate(() => {
    const data = new DataTransfer();
    document.activeElement.dispatchEvent(
      new ClipboardEvent("copy", {
        bubbles: true,
        cancelable: true,
        clipboardData: data,
      }),
    );
    return data.getData("text/plain");
  });
// Every value fits its column unless the column is at the 460px limit.
async function assertFits(page) {
  const clipped = await page.evaluate(() =>
    [...document.querySelectorAll("tbody td, thead th button")]
      .filter((n) => n.scrollWidth > n.clientWidth + 1 && n.offsetWidth < 455)
      .map((n) => n.textContent + " " + n.scrollWidth + ">" + n.clientWidth),
  );
  assert.deepEqual(clipped, []);
}

async function journey(browser) {
  const { page, errors } = await openWide(browser, { width: COLUMNS });

  // A query result: 100 rows by 120 columns, a fraction of them mounted.
  assert.ok((await mounted(page)) < 100 * 40, await mounted(page));
  assert.equal(await page.locator("thead th").count(), COLUMNS + 1);
  assert.equal(
    await page.locator("table").getAttribute("aria-colcount"),
    String(COLUMNS + 1),
  );
  await assertFits(page);

  // Typing leaves the rows alone, and a burst of keys is one storage write
  // now and one at the end, not one per key.
  await page.evaluate(() => {
    window.rowChanges = 0;
    new MutationObserver((list) => (window.rowChanges += list.length)).observe(
      document.querySelector("tbody"),
      { childList: true, subtree: true, attributes: true, characterData: true },
    );
    window.sessionWrites = 0;
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "session") window.sessionWrites++;
      return set.call(this, key, value);
    };
  });
  const typed = await page.evaluate(() => {
    const start = performance.now();
    document.querySelector(".cm-content").focus();
    for (let i = 0; i < 30; i++) document.execCommand("insertText", false, "x");
    return performance.now() - start;
  });
  assert.equal(await page.evaluate(() => window.rowChanges), 0);
  const writes = await page.evaluate(() => window.sessionWrites);
  assert.ok(writes <= 1 + Math.ceil(typed / 1000), writes + " writes");
  // Leaving the page keeps the last keys.
  const draft = await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent("pagehide"));
    return JSON.parse(localStorage.getItem("session")).tabs[0].sql;
  });
  assert.match(draft, /x{30}/);

  // The keyboard reaches both ends, and the cell with focus is on screen.
  await at(page, 0, 0).click();
  await page.keyboard.press("ArrowRight");
  assert.deepEqual(await focused(page), [0, 1]);
  await page.keyboard.press("End");
  assert.deepEqual(await focused(page), [0, COLUMNS - 1]);
  assert.ok(await visible(page));
  await settle(page);
  assert.ok((await mounted(page)) < 100 * 40);
  await assertFits(page);
  await page.keyboard.press("ArrowLeft");
  assert.deepEqual(await focused(page), [0, COLUMNS - 2]);
  await page.keyboard.press("Home");
  assert.deepEqual(await focused(page), [0, 0]);
  assert.ok(await visible(page));
  for (let i = 1; i <= 40; i++) {
    await page.keyboard.press("ArrowRight");
    assert.deepEqual(await focused(page), [0, i]);
  }
  assert.ok(await visible(page));

  // Focus and its keys survive scrolling the cell away.
  await scrollTo(page, 1e6);
  assert.deepEqual(await focused(page), [0, 40]);
  await page.keyboard.press("ArrowDown");
  assert.deepEqual(await focused(page), [1, 40]);
  assert.ok(await visible(page));

  // One Tab stop, wherever the window is.
  assert.equal(await page.locator('tbody [tabindex="0"]').count(), 1);

  // A block that spans unmounted columns copies whole.
  await page.keyboard.press(mod + "+Home");
  await page.keyboard.press("Shift+End");
  await page.keyboard.press("Shift+ArrowDown");
  const block = (await copied(page)).split("\n").map((r) => r.split("\t"));
  assert.deepEqual(
    block.map((r) => r.length),
    [COLUMNS, COLUMNS],
  );
  assert.equal(block[1][0], "2");
  await page.locator("footer").getByText("240 cells (2 × 120)").waitFor();
  // Its tint follows the window.
  await scrollTo(page, 3000);
  assert.ok((await page.locator("tbody td.in-range").count()) > 10);

  // Sweeping the mouse selects by column, not by DOM position.
  const from = await page.evaluate(() => {
    const box = document.querySelector(".scroll").getBoundingClientRect();
    return [box.left + 300, box.top + 60];
  });
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(from[0] + 300, from[1] + 70, { steps: 5 });
  await page.mouse.up();
  const [row, column] = await focused(page);
  const swept = (await copied(page)).split("\n").at(-1).split("\t").at(-1);
  assert.equal(await at(page, row, column).textContent(), swept || "null");

  await page.keyboard.press("Escape");

  // Text selected inside a cell stays selected while scrolling.
  await scrollTo(page, 0);
  await at(page, 4, 2).evaluate((cell) =>
    window.getSelection().selectAllChildren(cell),
  );
  const text = await page.evaluate(() => String(window.getSelection()));
  assert.ok(text);
  await scrollTo(page, 1e6);
  assert.equal(await page.evaluate(() => String(window.getSelection())), text);
  await page.evaluate(() => window.getSelection().removeAllRanges());

  // Find reads every column, mounted or not.
  await page.keyboard.press(mod + "+f");
  await page.getByLabel("Filter rows").fill("value 117 ");
  await settle(page);
  await page.locator("footer").getByText("300 rows", { exact: true }).waitFor();
  await page.getByLabel("Filter rows").fill("nothing has this");
  await page.getByText("No matching rows").waitFor();
  await page.keyboard.press("Escape");

  // Sorting, resizing, fitting and hiding a far column.
  await scrollTo(page, 1e6);
  const last = page.locator("thead th").last();
  const name = "column_" + (COLUMNS - 1);
  await last.getByRole("button", { name }).click();
  assert.equal(await last.getAttribute("aria-sort"), "ascending");
  await settle(page);
  assert.equal(
    await page.locator(".scroll").evaluate((n) => n.scrollLeft),
    0,
    "sorting returns to the top left, as before",
  );
  await scrollTo(page, 1e6);
  const edge = async () => (await last.boundingBox()).width;
  const before = await edge();
  await last.locator("button").press("Alt+ArrowRight");
  assert.equal(Math.round((await edge()) - before), 16);
  await last.locator(".col-resize").dblclick();
  await assertFits(page);
  assert.ok((await edge()) < before + 16);
  const target = page.locator(`thead th[aria-colindex="${COLUMNS}"]`);
  await target.click({ button: "right" });
  await page.getByText("Hide column", { exact: true }).click();
  assert.equal(await page.locator("thead th").count(), COLUMNS);
  await page.getByRole("button", { name: /1 hidden/ }).click();
  assert.equal(await page.locator("thead th").count(), COLUMNS + 1);

  // Editing a table: the draft survives scrolling away, and Tab moves to the
  // next editable column even when it has to be mounted first.
  await page.getByRole("button", { name: "wide", exact: true }).click();
  await page.locator('[aria-label="Refresh rows"]').waitFor();
  await at(page, 0, 3).waitFor();
  assert.ok((await mounted(page)) < 100 * 40);
  await at(page, 2, 5).dblclick();
  await page.locator(".cell-input").fill("kept");
  await scrollTo(page, 1e6);
  assert.equal(await page.locator(".cell-input").inputValue(), "kept");
  await scrollTo(page, 0);
  await page.locator(".cell-input").press("Tab");
  await at(page, 2, 5).getByText("kept", { exact: true }).waitFor();
  await page.waitForFunction(
    () => document.activeElement.getAttribute("aria-colindex") === "8",
  );
  const { column: sentColumn, value } = await page.evaluate(() =>
    window.sent.findLast((m) => m.op === "edit"),
  );
  assert.deepEqual([sentColumn, value], ["column_5", "kept"]);
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.locator(".cell-input").fill("end");
  await page.locator(".cell-input").press("Tab");
  // From the last column to the next row's first one that is not the key.
  await page.waitForFunction(
    () =>
      document.activeElement.getAttribute("aria-colindex") === "3" &&
      document.activeElement.parentElement.sectionRowIndex === 3,
  );
  assert.ok(await visible(page));

  assert.deepEqual(errors, []);
  await page.close();

  // Zoom scales the page, and the window math still lines up.
  const zoomed = await openWide(browser, {
    width: COLUMNS,
    init: () =>
      localStorage.setItem("preferences", JSON.stringify({ zoom: 140 })),
  });
  await at(zoomed.page, 0, 0).click();
  await zoomed.page.keyboard.press("End");
  assert.deepEqual(await focused(zoomed.page), [0, COLUMNS - 1]);
  assert.ok(await visible(zoomed.page));
  for (const left of [2500, 6000]) {
    await scrollTo(zoomed.page, left);
    const gap = await zoomed.page.evaluate(() => {
      const box = document.querySelector(".scroll").getBoundingClientRect();
      return [0.2, 0.5, 0.95].some((part) =>
        document
          .elementFromPoint(box.left + box.width * part, box.top + 120)
          .matches(".column-gap"),
      );
    });
    assert.equal(gap, false, "no gap may show inside the viewport");
  }
  assert.deepEqual(zoomed.errors, []);
  await zoomed.page.close();

  // At the limit and below, nothing is windowed.
  const narrow = await openWide(browser, { width: 30 });
  assert.equal(await mounted(narrow.page), 100 * 31);
  assert.equal(await narrow.page.locator("table.windowed").count(), 0);
  assert.deepEqual(narrow.errors, []);
  await narrow.page.close();
}

async function main() {
  const browser = await chromium.launch({
    channel: process.platform === "win32" ? "msedge" : "chrome",
  });
  try {
    await journey(browser);
    console.log("Wide results, column windowing and draft saving passed");
  } finally {
    await browser.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
