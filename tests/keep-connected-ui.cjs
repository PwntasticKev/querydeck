// Browser journey for connections that stay open: importing them, opening
// them at launch with a saved password, retrying one that is down, and
// coming back after a loss. Runs the production bundle against the real Rust
// bridge with networking disabled. Servers are played by SQLite files, and
// the test stands in for the system's password store.
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "querydeck-keep-"));
const importFile = path.join(folder, "import.json");
const db = spawn(require("./fixture-path.cjs"), [], {
  stdio: ["pipe", "pipe", "inherit"],
  env: { ...process.env, QUERYDECK_IMPORT: importFile },
});
const waiting = new Map();
let page;
require("readline")
  .createInterface({ input: db.stdout })
  .on("line", (raw) => {
    const reply = JSON.parse(raw);
    const direct = waiting.get(reply.id);
    if (direct) return waiting.delete(reply.id) && direct(reply);
    page?.evaluate((v) => window.receive(v), reply).catch(() => {});
  });
let serial = 0;
function ask(message) {
  const id = 900000 + ++serial;
  return new Promise((done) => {
    waiting.set(id, done);
    db.stdin.write(JSON.stringify({ ...message, id }) + "\n");
  });
}
const file = (name) => path.join(folder, name + ".sqlite");
async function create(name) {
  for (const message of [
    { op: "open", url: file(name) },
    {
      op: "query",
      sql: "CREATE TABLE notes(id INTEGER PRIMARY KEY, body TEXT); INSERT INTO notes(body) VALUES ('first'),('second')",
    },
    { op: "close" },
  ]) {
    const reply = await ask({ ...message, db: "make-" + name });
    assert.equal(reply.error, undefined, reply.error);
  }
}

const server = (name, environment, extra) => ({
  name,
  project: "Orders",
  environment,
  engine: "PostgreSQL",
  provider: "PostgreSQL",
  host: name.toLowerCase().replace(/\W+/g, "-") + ".invalid",
  port: 5432,
  user: "demo",
  database: "orders",
  ...extra,
});
const DENIED = 'password authentication failed for user "demo"';
const REFUSED = "Could not reach the server. Connection refused.";
// Stand-in servers by connection name.
const servers = {
  "Orders production": { file: "production", state: "none" },
  "Orders development": { file: "development", state: "none", down: REFUSED },
  "Orders archive": { file: "archive", state: "none", secret: true },
};
const names = new Map();
const vault = new Set();
const sent = [];
const lost = (wasSent) => ({
  error: wasSent
    ? "The connection to the database was lost while this was running."
    : "The connection to the database was lost. This request was not sent, so it changed nothing. Reconnect to continue.",
  lost: { sent: wasSent },
});
function play(message) {
  const s = servers[names.get(message.db)];
  if (!s) return null;
  if (message.op === "open") {
    if (s.down) return { error: s.down };
    if (s.deny) return { error: DENIED };
    const typed = new URL(message.url).password;
    const known = message.login && vault.has(message.login.id);
    if (s.secret && !typed && !known) return { error: DENIED };
    const save = message.login?.save;
    if (save) vault.add(message.db);
    if (save === false) vault.delete(message.db);
    s.dead = false;
    // Rust answers this one, so the reply gains what the vault did.
    message.url = file(s.file);
    s.saved = save ? { saved: true } : null;
    delete message.login;
    return null;
  }
  if (message.op === "close") return null;
  if (message.op === "forget") return vault.delete(message.db) && null;
  if (s.dead) return lost(false);
  if (s.cut === message.op) {
    s.cut = null;
    s.dead = true;
    return lost(true);
  }
  if (message.op === "scope") return { data: "orders · public", ms: 1 };
  if (message.op === "transaction") return { data: { state: s.state }, ms: 1 };
  return null;
}

async function learnNames() {
  const list = await page.evaluate(() =>
    JSON.parse(localStorage.getItem("profiles") ?? "[]"),
  );
  for (const p of list) names.set(p.id, p.name);
}
async function launch(browser) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    colorScheme: "light",
  });
  page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (route) => route.abort());
  await page.route("https://strata.test/**", (route) => {
    const name = new URL(route.request().url()).pathname;
    if (!["/", "/app.js", "/app.css"].includes(name)) return route.abort();
    return route.fulfill({
      path: name === "/" ? "ui/index.html" : "dist" + name,
    });
  });
  await page.exposeFunction("bridge", async (raw) => {
    const message = JSON.parse(raw);
    sent.push({ ...message });
    if (message.op === "open" && !names.has(message.db)) await learnNames();
    if (message.op === "open") await servers[names.get(message.db)]?.hold;
    const reply = play(message);
    if (reply)
      return page.evaluate((v) => window.receive(v), {
        id: message.id,
        ...reply,
      });
    const s = servers[names.get(message.db)];
    if (message.op === "open" && s?.saved) {
      const answer = await ask(message);
      return page.evaluate((v) => window.receive(v), {
        ...answer,
        id: message.id,
        data: s.saved,
      });
    }
    db.stdin.write(JSON.stringify(message) + "\n");
  });
  await page.addInitScript(() => {
    window.ipc = { postMessage: window.bridge };
  });
  await page.goto("https://strata.test/");
  return errors;
}

const shots = process.env.SHOTS;
const snap = async (name) => {
  if (!shots) return;
  await page.waitForTimeout(350);
  await page.screenshot({
    animations: "disabled",
    path: `${shots}/${name}.png`,
  });
};
async function snapAll(name) {
  if (!shots) return;
  await snap(name);
  await page.emulateMedia({ colorScheme: "dark" });
  await snap(name + "-dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await snap(name + "-narrow");
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ colorScheme: "light" });
}
const mod = process.platform === "darwin" ? "Meta" : "Control";
const row = (name) =>
  page.locator(".source", {
    has: page.getByRole("button", { name, exact: true }),
  });
const isOpen = (name) => row(name).locator(".dot:not(.off)").first().waitFor();
const button = (name) => page.getByRole("button", { name, exact: true });
const cell = (name) => page.getByRole("cell", { name, exact: true });
const dialog = () => page.locator("dialog");
const banner = () => page.locator(".lost");
const opens = (name) =>
  sent.filter((m) => m.op === "open" && names.get(m.db) === name).length;
const queries = () => sent.filter((m) => m.op === "query").length;
async function run(sql) {
  await page.locator(".cm-content").fill(sql);
  await page.keyboard.press(mod + "+End");
  await page.locator(".run-options button.primary:enabled").first().waitFor();
  await page.keyboard.press(mod + "+Shift+Enter");
}
const wake = () =>
  page.evaluate(() => window.dispatchEvent(new Event("online")));

async function imported(browser) {
  fs.writeFileSync(
    importFile,
    JSON.stringify({
      connections: [
        { ...server("Orders production", "production"), password: "hunter2" },
        server("Orders development", "development"),
        server("Orders archive", ""),
      ],
    }),
    { mode: 0o600 },
  );
  const errors = await launch(browser);
  // Open without a click. The password went nowhere near the page.
  await isOpen("Orders production");
  assert.equal(fs.existsSync(importFile), false);
  const stored = await page.evaluate(() => JSON.stringify(localStorage));
  assert.ok(!stored.includes("hunter2"));
  assert.match(stored, /savedLogin/);
  assert.ok(!JSON.stringify(sent).includes("hunter2"));
  assert.equal(
    sent.find((m) => m.op === "open" && m.login).login.save,
    undefined,
  );
  // Nothing on screen moved, and the two that failed say why.
  await row("Orders development").getByText("Can’t connect").waitFor();
  await row("Orders archive").getByText("Password needed").waitFor();
  assert.equal(await dialog().count(), 0);
  assert.equal(await page.locator(".tabs .strip > div").count(), 1);
  await snapAll("launch");
  return errors;
}

async function passwords() {
  // One that needs a password asks once.
  await row("Orders archive").locator("button").first().click();
  await dialog().getByText(DENIED).waitFor();
  assert.equal(await page.getByLabel(/^Save password in/).isChecked(), true);
  await page.getByLabel("Password", { exact: true }).fill("letmein");
  await dialog()
    .locator(".details-column")
    .evaluate((n) => {
      n.scrollTop = 200;
    });
  await snapAll("save-password");
  await button("Connect").click();
  await dialog().waitFor({ state: "detached" });
  await isOpen("Orders archive");
  assert.equal(vault.size, 1);
  const stored = await page.evaluate(() => localStorage.getItem("profiles"));
  assert.ok(!stored.includes("letmein"));

  // After a restart it opens by itself.
  await page.reload();
  await isOpen("Orders archive");
  await isOpen("Orders production");
  assert.equal(await dialog().count(), 0);
}

async function comesUp() {
  // A server that was down is opened once it answers.
  await row("Orders development").getByText("Can’t connect").waitFor();
  servers["Orders development"].down = null;
  await wake();
  await isOpen("Orders development");
}

async function lossesHeal() {
  const production = servers["Orders production"];
  await row("Orders production").locator("button").first().click();
  await run("select body from notes order by id");
  await cell("second").waitFor();

  // A read that never reached the server is sent again by itself.
  let before = opens("Orders production");
  production.dead = true;
  await run("select body as again from notes order by id");
  await page.locator("thead").getByText("again").waitFor();
  assert.equal(opens("Orders production"), before + 1);
  assert.equal(await banner().count(), 0);

  // So is a table page.
  production.dead = true;
  await page.locator('button[title^="notes · Drag into the editor"]').click();
  await cell("first").waitFor();
  await isOpen("Orders production");

  // A write is not. The connection comes back and says so.
  await button("New query").first().click();
  before = queries();
  await run("update notes set body = 'changed' where id = 1");
  await page.locator('button:enabled:text-is("Run on production")').waitFor();
  production.dead = true;
  await button("Run on production").click();
  await banner().getByText("Reconnected to Orders production").waitFor();
  await banner().getByText("Your statement was not sent.").waitFor();
  assert.equal(queries(), before + 1);
  await snapAll("reconnected");
  await button("Dismiss").click();
  await banner().waitFor({ state: "detached" });

  // A write that was under way may have finished, and is never repeated.
  before = queries();
  production.cut = "query";
  await run("update notes set body = 'once' where id = 1");
  await button("Run on production").click();
  await banner()
    .getByText(/may have completed/)
    .waitFor();
  await isOpen("Orders production");
  assert.equal(queries(), before + 1);
  await button("Dismiss").click();

  // Losing an open transaction waits for the user.
  production.state = "open";
  await run("select 1 as probe");
  await page.locator(".transaction").first().waitFor();
  before = opens("Orders production");
  production.cut = "query";
  await run("select 2 as probe");
  await banner()
    .getByText(/open transaction was lost/i)
    .waitFor();
  await wake();
  await page.waitForTimeout(300);
  assert.equal(opens("Orders production"), before);
  production.state = "none";
  await button("Reconnect").click();
  await isOpen("Orders production");
}

async function editWhileOpen() {
  // Editing an open connection reconnects it and keeps its drafts.
  const before = opens("Orders production");
  const draft = await page.locator(".cm-content").innerText();
  await row("Orders production")
    .locator("button")
    .first()
    .click({ button: "right" });
  await button("Edit connection").click();
  await page.getByLabel("Read only").check();
  await button("Save").click();
  await dialog().waitFor({ state: "detached" });
  await row("Orders production").getByLabel("Read only").waitFor();
  await isOpen("Orders production");
  assert.equal(opens("Orders production"), before + 1);
  assert.equal(sent.findLast((m) => m.op === "open").readOnly, true);
  assert.equal(await page.locator(".cm-content").innerText(), draft);
}

async function editWhileOpening() {
  // Details changed while the old ones are still opening win.
  const production = servers["Orders production"];
  let release;
  production.hold = new Promise((done) => {
    release = done;
  });
  await page.reload();
  await row("Orders production").getByText("Connecting…").waitFor();
  const before = opens("Orders production");
  await row("Orders production")
    .locator("button")
    .first()
    .click({ button: "right" });
  await button("Edit connection").click();
  await page.getByRole("checkbox", { name: "Read only" }).uncheck();
  await page.getByLabel("Password", { exact: true }).fill("rotated");
  await button("Save").click();
  await page.waitForTimeout(200);
  production.hold = null;
  release();
  await dialog().waitFor({ state: "detached" });
  await isOpen("Orders production");
  assert.equal(opens("Orders production"), before + 1);
  const last = sent.findLast(
    (m) => m.op === "open" && names.get(m.db) === "Orders production",
  );
  assert.equal(last.readOnly, false);
  // The password just typed is used, not an earlier one.
  assert.equal(new URL(last.url).password, "rotated");
}

async function refusedOnce() {
  // A refused password is not offered again on every request.
  const production = servers["Orders production"];
  await row("Orders production").locator("button").first().click();
  await page.locator('button[title^="notes · Drag into the editor"]').click();
  await cell("first").waitFor();
  const before = opens("Orders production");
  production.deny = true;
  production.dead = true;
  await wake();
  await banner().getByText(DENIED).waitFor();
  const strip = page.locator(".tabs .strip button[aria-pressed]");
  for (let i = 0; i < 3; i++) {
    await strip.first().click();
    await strip.last().click();
    await page.waitForTimeout(100);
  }
  assert.equal(opens("Orders production"), before + 1);
  production.deny = false;
  await button("Reconnect").click();
  await isOpen("Orders production");
}

// Pointing at a row swaps its dot for one button and moves nothing.
async function rowActions() {
  const source = row("Orders production");
  const name = source.locator(".source-name");
  const box = (part) => part.boundingBox();
  await page.mouse.move(700, 700);
  const [text, dot] = [await box(name), await box(source.locator(".dot"))];
  await source.hover();
  await page.waitForTimeout(200);
  assert.deepEqual(await box(name), text);
  const more = source.getByRole("button", { name: "Connection actions" });
  const at = await box(more);
  const middle = (b) => [b.x + b.width / 2, b.y + b.height / 2];
  middle(at).forEach((v, i) => assert.ok(Math.abs(v - middle(dot)[i]) < 1.5));
  await snap("row-hover");
  await more.click();
  const menu = page.locator("dialog.tab-actions");
  await menu.getByRole("button", { name: "Edit connection" }).waitFor();
  assert.ok((await box(menu)).y >= at.y + at.height);
  await snap("row-menu");
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  assert.equal(await more.evaluate((n) => n === document.activeElement), true);
  await page.emulateMedia({ colorScheme: "dark" });
  await source.hover();
  await snap("row-hover-dark");
  await page.emulateMedia({ colorScheme: "light" });
  // A narrow window shows the dot and the button side by side.
  await page.setViewportSize({ width: 390, height: 844 });
  await button("Show sidebar").click();
  await more.waitFor();
  const [side, status] = [await box(more), await box(source.locator(".dot"))];
  assert.ok(side.x >= status.x + status.width);
  await snap("row-narrow");
  await button("Hide sidebar").click();
  await page.setViewportSize({ width: 1280, height: 800 });
}

// Opening a project turns its connections into bubbles, moves their actions
// beside its name, and shows the tables of one of them.
async function bubbles() {
  const current = page.locator(".source.working > button");
  const shows = (name) =>
    page.waitForFunction(
      (n) =>
        document
          .querySelector(".source.working > button")
          ?.getAttribute("aria-label") === n,
      name,
    );
  const pick = (name) => page.locator(`.rail-tile[aria-label="${name}"]`);
  await pick("All connections").click();
  await page.locator('.source[data-id="sample"] > button').click();
  await shows("Storefront");
  await pick("Orders").click();
  // Never used in this run, or used last: either way one of its own is shown.
  await page.locator(".source.bubble.working").waitFor();
  assert.equal(await page.locator(".search-scope").count(), 0);
  const text = (name) => row(name).locator("button").first().innerText();
  assert.equal(await text("Orders production"), "Prod");
  assert.equal(await text("Orders development"), "Dev");
  // Production is not colored like an error.
  const color = (name) =>
    row(name)
      .locator(".env")
      .evaluate((n) => getComputedStyle(n).color);
  await row("Orders development").locator("button").first().click();
  await shows("Orders development");
  await page.waitForTimeout(200);
  assert.equal(await color("Orders production"), await color("Orders archive"));
  await row("Orders development").locator("button").first().click();
  await shows("Orders development");
  const tabs = await page.locator(".tabs .strip > div").count();
  // The one used last comes back, in the tab it was in.
  await pick("All connections").click();
  await page.locator('.source[data-id="sample"] > button').click();
  await pick("Orders").click();
  await shows("Orders development");
  assert.equal(await page.locator(".tabs .strip > div").count(), tabs);
  await snapAll("bubbles");
  const actions = page.locator(
    '.sidebarTitle [aria-label="Connection actions"]',
  );
  await actions.click();
  const menu = page.locator("dialog.tab-actions");
  await menu.getByText("Orders development", { exact: true }).waitFor();
  await snap("bubbles-menu");
  await page.keyboard.press("Escape");
  await row("Orders production")
    .locator("button")
    .first()
    .click({ button: "right" });
  await menu.getByText("Orders production", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await current.getAttribute("aria-label"), "Orders development");
  // A narrow window keeps the drawer open, ready for a table.
  await pick("All connections").click();
  await page.locator('.source[data-id="sample"] > button').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await button("Show sidebar").click();
  await pick("Orders").click();
  await shows("Orders development");
  await snap("bubbles-mobile");
  await pick("All connections").click();
  await button("Hide sidebar").click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await row("Orders production").locator("button").first().click();
  await shows("Orders production");
}

async function staysClosed() {
  // Disconnect means it, until the connection is opened again.
  await row("Orders production").hover();
  await row("Orders production")
    .getByRole("button", { name: "Connection actions" })
    .click();
  await button("Disconnect").click();
  await dialog().getByRole("button", { name: "Disconnect" }).click();
  await row("Orders production").getByText("Disconnected").waitFor();
  const before = opens("Orders production");
  await wake();
  await page.waitForTimeout(300);
  assert.equal(opens("Orders production"), before);
  await row("Orders production").locator("button").first().click();
  await isOpen("Orders production");

  // The setting turns all of it off.
  await button("Settings").first().click();
  await dialog().getByRole("button", { name: "Connections" }).click();
  await snapAll("settings-connections");
  await page.getByLabel("Keep connections open").uncheck();
  await page.keyboard.press("Escape");
  const count = sent.filter((m) => m.op === "open").length;
  await page.reload();
  await row("Orders production").getByText("Disconnected").waitFor();
  await page.waitForTimeout(300);
  assert.equal(sent.filter((m) => m.op === "open").length, count);

  // Removing a connection removes its password too.
  await row("Orders archive")
    .locator("button")
    .first()
    .click({ button: "right" });
  await button("Remove connection").click();
  await dialog().getByRole("button", { name: "Remove" }).click();
  await row("Orders archive").waitFor({ state: "detached" });
  assert.equal(
    sent.some((m) => m.op === "forget"),
    true,
  );
}

// A damaged file is reported and kept, and the app still starts.
async function damagedImport() {
  fs.writeFileSync(importFile, '{"connections":[]}hunter2', { mode: 0o600 });
  await page.reload();
  await page.getByText(/import file is not valid/).waitFor();
  await row("Orders production").waitFor();
  assert.ok(!(await page.locator("body").innerText()).includes("hunter2"));
  assert.equal(fs.existsSync(importFile), true);
}

async function main() {
  const browser = await chromium.launch({
    channel: process.platform === "win32" ? "msedge" : "chrome",
  });
  try {
    for (const s of Object.values(servers)) await create(s.file);
    const errors = await imported(browser);
    console.log("Import and connecting at launch passed");
    await passwords();
    console.log("Saved passwords passed");
    await comesUp();
    await lossesHeal();
    console.log("Reconnecting without a click passed");
    await editWhileOpen();
    await editWhileOpening();
    await refusedOnce();
    console.log("Edits and refused passwords passed");
    await rowActions();
    await bubbles();
    await staysClosed();
    console.log("Disconnect, the setting and removal passed");
    await damagedImport();
    console.log("A damaged import file passed");
    assert.deepEqual(errors, []);
  } catch (e) {
    if (process.env.FAIL_SHOT)
      await page?.screenshot({ path: process.env.FAIL_SHOT });
    throw e;
  } finally {
    await browser.close();
  }
}
db.on("exit", () =>
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 }),
);
main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.stdin.end());
