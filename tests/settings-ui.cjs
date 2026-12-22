const { chromium } = require("playwright");
const assert = require("node:assert/strict");
async function main() {
  const browser = await chromium.launch({
    channel: process.platform === "win32" ? "msedge" : "chrome",
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 1140, height: 790 },
    });
    page.setDefaultTimeout(3000);
    const errors = [];
    page.on("pageerror", (e) => {
      errors.push(e.message);
      console.error(e);
    });
    await page.route("https://querydeck.test/**", (route) => {
      const file = new URL(route.request().url()).pathname;
      return route.fulfill({
        path: file === "/" ? "ui/index.html" : "dist" + file,
      });
    });
    await page.addInitScript(() => {
      window.ipc = {
        postMessage(raw) {
          const { op, id } = JSON.parse(raw);
          window.receive({
            id,
            ms: 2,
            data:
              op === "catalog"
                ? { rows: [["orders", "table"]] }
                : { columns: ["id"], rows: [[1]], fields: [] },
          });
        },
      };
    });
    await page.goto("https://querydeck.test/");
    const button = (name) => page.getByRole("button", { name, exact: true });
    const press = (key) => page.keyboard.press(key);
    const editor = page.locator(".editor .cm-content");
    await editor.click();
    await press("ControlOrMeta+a");
    await page.keyboard.type("select 42;");
    await button("Settings").click();
    await button("Dark dimmed").click();
    await button("Teal").click();
    await page.getByLabel("Interface zoom").selectOption("140%");
    const bounds = await page.locator("dialog").boundingBox();
    assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= 790);
    await press("Escape");
    await page.locator('aside [title^="orders · "]').click({ button: "right" });
    const menu = await page.locator(".relation-menu").boundingBox();
    assert.ok(menu.y >= 0 && menu.y + menu.height <= 790, JSON.stringify(menu));
    await press("Escape");
    const divider = page.locator(".query-divider");
    const start = await divider.boundingBox();
    await page.mouse.move(start.x + 40, start.y + start.height / 2);
    await page.mouse.down();
    await page.mouse.move(start.x + 40, start.y + start.height / 2 + 60);
    await page.mouse.up();
    const moved = await divider.boundingBox();
    assert.ok(
      Math.abs(moved.y - start.y - 60) < 2,
      "Drag follows the pointer at 140%",
    );
    await divider.dblclick();
    await button("Settings").click();
    await page.getByLabel("Interface zoom").selectOption("100%");
    await page.locator("dialog").getByText("Your profile").click();
    await page.getByLabel("Display name").fill("Kay Smith");
    await button("Cat").click();
    await button("SQL editor").click();
    await page.getByLabel("Minimap").check();
    await page.getByLabel("Line numbers").uncheck();
    await page.getByLabel("Word wrap").uncheck();
    await page.getByLabel("Fold controls").uncheck();
    await page.getByLabel("Font size").selectOption("18 px");
    await page.getByLabel("Editor theme").selectOption("Midnight");
    await page.getByLabel("Keyword case on format").selectOption("upper");
    await page.locator(".sql-preview canvas").first().waitFor();
    await button("Shortcuts").click();
    await button("Shortcut for New query").click();
    await press("ControlOrMeta+w");
    await page.getByText(/Already assigned/).waitFor();
    await press("ControlOrMeta+Shift+j");
    await press("Escape");
    await page.locator("dialog").waitFor({ state: "detached" });
    assert.equal(await editor.innerText(), "select 42;");
    assert.equal(
      await editor.evaluate((el) => getComputedStyle(el).fontSize),
      "18px",
    );
    assert.equal(await page.locator(".cm-lineNumbers").isVisible(), false);
    assert.equal(await page.locator(".cm-foldGutter").isVisible(), false);
    assert.equal(
      await editor.evaluate((el) => el.classList.contains("cm-lineWrapping")),
      false,
    );
    await button("Format SQL").click();
    assert.match(await editor.innerText(), /SELECT/);
    await press("ControlOrMeta+Shift+j");
    assert.equal((await editor.innerText()).trim(), "");
    await press("ControlOrMeta+1");
    assert.match(await editor.innerText(), /SELECT/);
    await page.reload();
    await page.locator(".dimmed .editor canvas").first().waitFor();
    await page.locator(".profile-button .lucide-cat").waitFor();
    await press("ControlOrMeta+,");
    await button("Shortcuts").click();
    assert.match(await button("Shortcut for New query").innerText(), /Shift J/);
    await button("Shortcut for New query").click();
    await press("Escape");
    await page.locator("dialog[open]").waitFor();
    await button("Shortcut for New query")
      .locator("..")
      .getByText("Clear")
      .click();
    await press("Escape");
    await press("ControlOrMeta+Shift+j");
    assert.match(await editor.innerText(), /select/i);
    await press("ControlOrMeta+,");
    await button("Shortcuts").click();
    await button("Reset all shortcuts").click();
    await press("Escape");
    await press("ControlOrMeta+t");
    assert.equal((await editor.innerText()).trim(), "");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
