// Browser journey for dragging connections into project groups: onto a
// group heading, between rows, onto a rail tile and onto the new-project
// tile, plus Escape and the fixed sample connection. Runs the production
// bundle against the real Rust bridge with networking disabled.
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");

const db = spawn(require("./fixture-path.cjs"), [], {
  stdio: ["pipe", "pipe", "inherit"],
});
const replies = [];
require("readline")
  .createInterface({ input: db.stdout })
  .on("line", (raw) =>
    replies
      .at(-1)
      ?.evaluate((v) => window.receive(v), JSON.parse(raw))
      .catch(console.error),
  );

const offline = (id, name, extra = {}) => ({
  id,
  engine: "PostgreSQL",
  name,
  host: "db.invalid",
  user: "demo",
  port: 5432,
  database: "demo",
  ...extra,
});
const seed = {
  profiles: [
    offline("db-billing", "Billing"),
    offline("db-fleet", "Fleet prod", {
      project: "Fleetworks",
      environment: "production",
    }),
    offline("db-scratch", "Scratch"),
  ],
  projects: ["Fleetworks", "Haul360"],
};

async function launch(browser, options) {
  const page = await browser.newPage(options);
  page.setDefaultTimeout(5000);
  const errors = [];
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
    const message = JSON.parse(raw);
    const memory = message.op === "open" && message.url === ":memory:";
    if (["open", "test"].includes(message.op) && !memory)
      return page.evaluate(
        (id) => window.receive({ id, error: "Blocked in this test" }),
        message.id,
      );
    db.stdin.write(raw + "\n");
  });
  replies.push(page);
  await page.addInitScript((seed) => {
    window.ipc = { postMessage: window.bridge };
    if (localStorage.getItem("seeded")) return;
    localStorage.setItem("seeded", "1");
    localStorage.setItem("profiles", JSON.stringify(seed.profiles));
    localStorage.setItem("projects", JSON.stringify(seed.projects));
  }, seed);
  await page.goto("https://strata.test/");
  await page.getByText("Olivia Bennett", { exact: true }).waitFor();
  return { page, errors };
}

function helpers(page) {
  const row = (id) => page.locator('.source[data-id="' + id + '"] > button');
  const heading = (name) =>
    page.locator('.project-heading[data-drop-project="' + name + '"]');
  const group = (name) =>
    page.locator('.project-group[data-project="' + name + '"]');
  const names = (name) =>
    group(name)
      .locator(".source .profile-name > span, .source .connection-text > span")
      .allInnerTexts();
  const stored = () =>
    page.evaluate(() =>
      Object.fromEntries(
        JSON.parse(localStorage.getItem("profiles")).map((p) => [
          p.id,
          p.project ?? "",
        ]),
      ),
    );
  // A real pointer drag: press, pass the threshold, glide, release.
  async function drag(from, to, { at = "center", escape = false, hold } = {}) {
    await from.scrollIntoViewIfNeeded();
    const a = await from.boundingBox();
    const x = a.x + a.width / 2;
    const y = a.y + a.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 8, y + 8, { steps: 3 });
    // Like a person who scrolls the list to the target mid-drag.
    await to.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const b = await to.boundingBox();
    const ty =
      at === "top"
        ? b.y + 4
        : at === "bottom"
          ? b.y + b.height - 4
          : b.y + b.height / 2;
    await page.mouse.move(b.x + b.width / 2, ty, { steps: 8 });
    if (hold) await hold(b.x + b.width / 2, ty);
    if (escape) await page.keyboard.press("Escape");
    await page.mouse.up();
  }
  const snap = async (name) => {
    await page.screenshot({
      animations: "disabled",
      path: "screenshots/" + name + ".png",
    });
  };
  return { row, heading, group, names, stored, drag, snap };
}

async function journey(page) {
  const { row, heading, group, names, stored, drag, snap } = helpers(page);
  // All connections groups by project, with an empty project still shown.
  assert.deepEqual(await names("Fleetworks"), ["Fleet prod"]);
  assert.deepEqual(await names("Haul360"), []);
  await group("Haul360").getByText("Drag a connection here").waitFor();
  assert.deepEqual(await names(""), ["Billing", "Scratch", "Storefront"]);
  await snap("groups-light");

  // Onto a heading: joins the end of that project.
  await drag(row("db-billing"), heading("Haul360"), {
    hold: async () => {
      await page.locator(".connection-ghost").waitFor();
      assert.match(
        await heading("Haul360").getAttribute("class"),
        /drop-target/,
      );
      assert.match(
        await page
          .locator('.source[data-id="db-billing"]')
          .getAttribute("class"),
        /dragged/,
      );
      await snap("groups-dragging");
    },
  });
  assert.deepEqual(await names("Haul360"), ["Billing"]);
  assert.equal((await stored())["db-billing"], "Haul360");
  assert.equal(await page.locator(".connection-ghost").count(), 0);

  // Between rows: lands above the row and takes its project.
  await drag(row("db-scratch"), row("db-fleet"), { at: "top" });
  assert.deepEqual(await names("Fleetworks"), ["Scratch", "Fleet prod"]);
  // Below the last row of a group.
  await drag(row("db-scratch"), row("db-fleet"), { at: "bottom" });
  assert.deepEqual(await names("Fleetworks"), ["Fleet prod", "Scratch"]);

  // Onto a rail tile.
  await drag(
    row("db-billing"),
    page.locator('.rail-tile[aria-label="Fleetworks"]'),
  );
  assert.deepEqual(await names("Fleetworks"), [
    "Fleet prod",
    "Scratch",
    "Billing",
  ]);
  assert.deepEqual(await names("Haul360"), []);

  // Escape cancels, and nothing moves.
  await drag(row("db-billing"), heading("Haul360"), { escape: true });
  assert.deepEqual(await names("Haul360"), []);
  assert.equal(await page.locator(".connection-ghost").count(), 0);

  // The sample connection stays put.
  await drag(row("sample"), heading("Haul360"));
  assert.deepEqual(await names("Haul360"), []);

  // Back out of every project.
  await drag(row("db-billing"), heading(""));
  assert.equal((await stored())["db-billing"], "");

  // Onto the new-project tile: name it, and the connection moves in.
  await drag(row("db-scratch"), page.locator(".rail-tile.add"));
  const dialog = page.locator("dialog");
  await dialog.getByText("Scratch moves into it.").waitFor();
  await snap("groups-new-project");
  await dialog.getByLabel("Project name").fill("Archive");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  await page.locator(".sidebar-heading").getByText("Archive").waitFor();
  assert.equal((await stored())["db-scratch"], "Archive");
  await page.locator('.source[data-id="db-scratch"]').waitFor();

  // A drop never also opens the connection, and a plain click still does.
  await page.locator('.rail-tile[aria-label="All connections"]').click();
  await heading("Haul360").click();
  assert.equal(await group("Haul360").locator(".group-empty").count(), 0);
  await heading("Haul360").click();
  console.log("Dragging connections into projects passed");
}

// A project image replaces the initials, survives a rename and a reload,
// and goes away with Remove image.
async function images(page) {
  const { snap } = helpers(page);
  const tile = (name) => page.locator('.rail-tile[aria-label="' + name + '"]');
  const menu = async (name, item) => {
    await tile(name).click({ button: "right" });
    await page.getByRole("button", { name: item, exact: true }).click();
  };
  const choose = async (item, file) => {
    const chooser = page.waitForEvent("filechooser");
    await menu("Fleetworks", item);
    await (await chooser).setFiles(file);
  };
  // Waits for a loaded image other than `old`, and returns its source.
  const shown = async (name, old = "") => {
    const img = await tile(name).locator("img").elementHandle();
    await page.waitForFunction(
      ([el, old]) => el.src !== old && el.complete && el.naturalWidth === 96,
      [img, old],
    );
    return img.getAttribute("src");
  };
  await choose("Add image…", "ui/QueryDeck.png");
  const first = await shown("Fleetworks");
  await snap("project-image");
  // Gray and faded until it is pointed at or opened. The status dot is never dimmed.
  const gray = async (want) => {
    const img = await tile("Fleetworks").locator("img").elementHandle();
    await page.waitForFunction(
      ([el, want]) => {
        const { filter, opacity } = getComputedStyle(el);
        return filter + " " + opacity === want;
      },
      [img, want ? "grayscale(1) 0.45" : "none 1"],
    );
  };
  const rest = () => page.mouse.move(700, 400);
  await tile("All connections").click();
  await rest();
  await gray(true);
  await tile("Fleetworks").hover();
  await gray(false);
  await tile("Fleetworks").click();
  await rest();
  await tile("Fleetworks").evaluate((el) => el.blur());
  await gray(false);
  await tile("Haul360").click();
  await rest();
  await gray(true);
  await tile("All connections").click();
  await choose("Change image…", {
    name: "logo.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><rect width="40" height="20" fill="teal"/></svg>',
    ),
  });
  const before = await shown("Fleetworks", first);

  // A file that is not an image is refused and the old image stays.
  await choose("Change image…", {
    name: "notes.png",
    mimeType: "image/png",
    buffer: Buffer.from("not an image"),
  });
  await page.getByText("Choose a PNG, JPEG, WebP, GIF or SVG image.").waitFor();
  await page.keyboard.press("Escape");
  assert.equal(
    await tile("Fleetworks").locator("img").getAttribute("src"),
    before,
  );

  await menu("Fleetworks", "Rename project");
  await page.locator("dialog").getByLabel("Project name").fill("Fleet");
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  assert.equal(await shown("Fleet"), before);
  await page.reload();
  assert.equal(await shown("Fleet"), before);
  await menu("Fleet", "Remove image");
  await tile("Fleet").getByText("F", { exact: true }).waitFor();
  assert.equal(await tile("Fleet").locator("img").count(), 0);
  console.log("Project images passed");
}

// Tiles in the rail are dragged, or moved with Shift and the arrow keys. The
// order is kept, and the groups in the list follow it.
async function reorder(page) {
  const { snap } = helpers(page);
  const tiles = page.locator(".rail-tile[data-project]");
  const order = () =>
    tiles.evaluateAll((all) => all.map((n) => n.dataset.project));
  const pressed = page.locator('.rail-tile[aria-pressed="true"]');
  const picked = await pressed.getAttribute("aria-label");
  const first = await order();
  assert.ok(first.length >= 3);
  const centre = async (i) => {
    const b = await tiles.nth(i).boundingBox();
    return [b.x + b.width / 2, b.y + b.height / 2];
  };
  async function drag(from, to, before = async () => {}) {
    const [end] = [await centre(to)];
    await page.mouse.move(...(await centre(from)));
    await page.mouse.down();
    await page.mouse.move(end[0] + 30, end[1], { steps: 12 });
    await page.waitForTimeout(200);
    await before();
    await page.mouse.up();
  }
  const last = first.length - 1;
  await drag(0, last, () => snap("rail-dragging"));
  const moved = [...first.slice(1), first[0]];
  assert.deepEqual(await order(), moved);
  // The drag did not also select the project.
  assert.equal(await pressed.getAttribute("aria-label"), picked);
  await page.reload();
  await tiles.first().waitFor();
  assert.deepEqual(await order(), moved);

  await drag(last, 0, () => page.keyboard.press("Escape"));
  assert.deepEqual(await order(), moved);
  await drag(last, 0);
  assert.deepEqual(await order(), first);

  await tiles.first().focus();
  await page.keyboard.press("Shift+ArrowUp");
  assert.deepEqual(await order(), first);
  await page.keyboard.press("Shift+ArrowDown");
  assert.deepEqual(await order(), [first[1], first[0], ...first.slice(2)]);
  const focused = () =>
    page.evaluate(() => document.activeElement.dataset.project);
  assert.equal(await focused(), first[0]);
  await page.keyboard.press("Shift+ArrowUp");
  assert.deepEqual(await order(), first);
  assert.equal(await focused(), first[0]);
  // A plain click still selects.
  await tiles.nth(1).click();
  assert.equal(await pressed.getAttribute("aria-label"), first[1]);
  await page.locator('.rail-tile[aria-label="All connections"]').click();
  const groups = await page
    .locator(".sources [data-drop-project]")
    .evaluateAll((all) => all.map((n) => n.dataset.dropProject));
  assert.deepEqual([...new Set(groups.filter(Boolean))], first);
  console.log("Reordering projects passed");
}

async function gallery(page, suffix) {
  const { snap } = helpers(page);
  await snap("groups-" + suffix);
  // The rail mid-drag, with the tile under the pointer.
  const box = await page
    .locator(".rail-tile[data-project]")
    .first()
    .boundingBox();
  await page.mouse.move(box.x + 16, box.y + 16);
  await page.mouse.down();
  await page.mouse.move(box.x + 16, box.y + 44, { steps: 6 });
  await page.waitForTimeout(200);
  await snap("rail-dragging-" + suffix);
  await page.keyboard.press("Escape");
  await page.mouse.up();
}

async function main() {
  const browser = await chromium.launch({
    channel: process.platform === "win32" ? "msedge" : "chrome",
  });
  try {
    const light = await launch(browser, {
      viewport: { width: 1380, height: 860 },
      colorScheme: "light",
    });
    await journey(light.page);
    await images(light.page);
    await reorder(light.page);
    assert.deepEqual(light.errors, []);
    await light.page.close();
    for (const [suffix, options] of [
      ["dark", { viewport: { width: 1380, height: 860 }, colorScheme: "dark" }],
      [
        "mobile",
        { viewport: { width: 390, height: 844 }, colorScheme: "light" },
      ],
    ]) {
      const run = await launch(browser, options);
      if (suffix === "mobile")
        await run.page
          .getByRole("button", { name: "Show sidebar", exact: true })
          .click();
      await gallery(run.page, suffix);
      assert.deepEqual(run.errors, []);
      await run.page.close();
    }
    console.log("Dark and 390px captures passed");
  } finally {
    await browser.close();
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.stdin.end());
