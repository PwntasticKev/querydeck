// Browser journey for connection safety: read only connections, the stricter
// review on production, and a connection whose session is lost. Runs the
// production bundle against the real Rust bridge with networking disabled.
// The lost server is played by a real SQLite file behind a PostgreSQL
// profile, with the losses that Rust reports injected on request.
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "querydeck-safety-"));
const saved = path.join(folder, "saved");
fs.mkdirSync(saved);
const db = spawn(require("./fixture-path.cjs"), [], {
  stdio: ["pipe", "pipe", "inherit"],
  env: { ...process.env, QUERYDECK_EXPORT_DIR: saved },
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
// Enough columns for the grid to mount only those near the viewport.
const WIDE = Array.from({ length: 60 }, (_, i) => "column_" + (i + 1));
async function create(name) {
  const id = "make-" + name;
  for (const message of [
    { op: "open", url: file(name) },
    {
      op: "query",
      sql:
        "CREATE TABLE notes(id INTEGER PRIMARY KEY, body TEXT); INSERT INTO notes(body) VALUES ('first'),('second');" +
        `CREATE TABLE wide(id INTEGER PRIMARY KEY, ${WIDE.join(" TEXT, ")} TEXT); INSERT INTO wide(id, ${WIDE[0]}, ${WIDE.at(-1)}) VALUES (1, 'near', 'far')`,
    },
    { op: "close" },
  ]) {
    const reply = await ask({ ...message, db: id });
    assert.equal(reply.error, undefined, reply.error);
  }
}

const sqlite = (id, name, extra) => ({
  id,
  name,
  engine: "SQLite",
  path: file(id),
  ...extra,
});
const profiles = () => [
  sqlite("scratch", "Scratch"),
  sqlite("ledger", "Ledger", { readOnly: true }),
  sqlite("orders", "Orders live", { environment: "production" }),
  {
    id: "billing",
    name: "Billing",
    engine: "PostgreSQL",
    host: "db.invalid",
    user: "demo",
    port: 5432,
    database: "billing",
  },
];

// The stand-in server. `cut` ends the session: the next request of that kind
// was already sent, everything after it was not.
const server = { cut: null, dead: false, refuse: null, state: "none" };
const sent = [];
function lost(message, wasSent) {
  server.dead = true;
  return {
    error: wasSent
      ? "The connection to the database was lost while this was running. Details: server closed the connection unexpectedly"
      : "The connection to the database was lost. This request was not sent, so it changed nothing. Reconnect to continue.",
    lost: { sent: wasSent },
  };
}
function billing(message) {
  if (message.op === "open") {
    if (server.refuse) return { error: server.refuse };
    server.dead = false;
    server.state = "none";
    message.url = file("billing");
    return null;
  }
  if (message.op === "close") return null;
  if (server.dead) return lost(message, false);
  if (server.cut === message.op) {
    server.cut = null;
    return lost(message, true);
  }
  if (message.op === "scope") return { data: "billing · public", ms: 1 };
  if (message.op === "transaction")
    return { data: { state: server.state }, ms: 1 };
  return null;
}

async function launch(browser) {
  page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
    colorScheme: "light",
  });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.context().setOffline(true);
  await page.route("**/*", (route) => route.abort());
  await page.route("https://strata.test/**", (route) => {
    const name = new URL(route.request().url()).pathname;
    if (!["/", "/app.js", "/app.css"].includes(name)) return route.abort();
    return route.fulfill({
      path: name === "/" ? "ui/index.html" : "dist" + name,
    });
  });
  await page.exposeFunction("bridge", (raw) => {
    const message = JSON.parse(raw);
    sent.push(message);
    const reply = message.db === "billing" ? billing(message) : null;
    if (reply)
      return page.evaluate((v) => window.receive(v), {
        id: message.id,
        ...reply,
      });
    db.stdin.write(JSON.stringify(message) + "\n");
  });
  await page.addInitScript((seed) => {
    window.ipc = { postMessage: window.bridge };
    if (localStorage.getItem("profiles")) return;
    localStorage.setItem("profiles", JSON.stringify(seed));
    // Reconnecting by hand. keep-connected-ui.cjs covers the default.
    localStorage.setItem("preferences", '{"autoConnect":false}');
  }, profiles());
  await page.goto("https://strata.test/");
  return errors;
}

const shots = process.env.SHOTS;
const snap = async (name) => {
  if (!shots) return;
  // Published screenshots must not show this computer's folders.
  await page.evaluate((folder) => {
    for (const el of document.querySelectorAll("small"))
      if (el.firstChild?.data?.startsWith(folder))
        el.firstChild.data =
          "/data/" + el.firstChild.data.slice(folder.length + 1);
  }, folder);
  // Let theme transitions finish.
  await page.waitForTimeout(400);
  await page.screenshot({
    animations: "disabled",
    path: `${shots}/${name}.png`,
  });
};
const mod = process.platform === "darwin" ? "Meta" : "Control";
const editor = () => page.locator(".cm-content");
const row = (id) => page.locator(`.source[data-id="${id}"] > button`).first();
const button = (name) => page.getByRole("button", { name, exact: true });
const table = () =>
  page.locator('button[title^="notes · Drag into the editor"]');
const cell = (name) => page.getByRole("cell", { name, exact: true });
const dialog = () => page.locator("dialog");
const queries = (id) => sent.filter((m) => m.op === "query" && m.db === id);
const label = (id) => page.locator(`.source[data-id="${id}"]`).first();
async function type(sql) {
  // A closed dialog hands focus back a frame later, which would drop the
  // selection that fill is about to replace.
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      ),
  );
  await editor().fill(sql);
  assert.equal(await editor().innerText(), sql);
  await page.keyboard.press(mod + "+End");
}
// The chords do nothing while an earlier statement is still finishing.
async function chord(keys) {
  await page.locator(".run-options button.primary:enabled").first().waitFor();
  await page.keyboard.press(mod + "+" + keys);
}
const runAll = () => chord("Enter");
// The bundled default for Run current.
const runCurrent = () => chord("Shift+Enter");
async function palette(command) {
  await page.keyboard.press(mod + "+k");
  await dialog()
    .getByRole("combobox")
    .fill(">" + command);
  return dialog().getByRole("option", { name: command }).first();
}
const closeDialog = async () => {
  await page.keyboard.press("Escape");
  await dialog().waitFor({ state: "detached" });
};
async function connect(id) {
  await row(id).click();
  await label(id).locator(".dot:not(.off)").waitFor();
}

async function readOnly() {
  // The setting is off for a profile saved before it existed.
  await connect("scratch");
  assert.equal(sent.findLast((m) => m.op === "open").readOnly, false);
  assert.equal(await label("scratch").getByLabel("Read only").count(), 0);
  await table().click();
  await cell("first").waitFor();
  await page.locator('[aria-label="Insert row"]:enabled').waitFor();

  // On, it is sent to Rust and shown before and after connecting.
  await label("ledger").getByLabel("Read only").waitFor();
  await connect("ledger");
  assert.equal(sent.findLast((m) => m.op === "open").readOnly, true);
  await page.locator(".tools .env-tag.read-only").waitFor();
  await type("update notes set body = 'changed'");
  await runAll();
  await dialog()
    .getByText(/This connection is read only/)
    .waitFor();
  await snap("read-only-review");
  await dialog().getByRole("button", { name: "Run SQL" }).click();
  await page
    .getByText(/read only/i)
    .last()
    .waitFor();
  await page.locator('.error, [role="alert"]').first().waitFor();
  const after = await ask({
    op: "query",
    db: "ledger",
    sql: "SELECT count(*) FROM notes WHERE body = 'changed'",
  });
  assert.deepEqual(after.data.rows, [["0"]]);

  // Changes are turned off with the reason, and reading still works.
  await table().click();
  await cell("first").waitFor();
  const insert = button("Insert row");
  assert.equal(await insert.isDisabled(), true);
  assert.match(await insert.getAttribute("title"), /read only/i);
  await cell("first").dblclick();
  await dialog().getByText("5 characters").waitFor();
  assert.equal(await page.locator("td input, td textarea").count(), 0);
  await page.keyboard.press("Escape");
  await dialog().waitFor({ state: "detached" });
  await table().click({ button: "right" });
  for (const name of [
    "Edit table…",
    "Import data…",
    "Truncate table…",
    "Delete table…",
  ]) {
    const item = page.locator(".relation-menu button", { hasText: name });
    assert.equal(await item.isDisabled(), true, name);
    assert.match(await item.getAttribute("title"), /read only/i);
  }
  await snap("read-only");
  await page.keyboard.press("Escape");

  // A full export only reads, so it still works here. The message about it
  // and the lock both hold in a grid that mounts a part of its columns.
  await button("New query").first().click();
  await type("select * from wide");
  await runAll();
  await cell("near").waitFor();
  await button("Export data").click();
  await dialog().getByRole("radio", { name: "NDJSON" }).check();
  await button("Export full result").click();
  const status = page.locator(".export-status");
  await status.getByText(/^Exported 1 row of .+ to NDJSON$/).waitFor();
  const [name] = fs.readdirSync(saved);
  const line = fs.readFileSync(path.join(saved, name), "utf8");
  assert.equal(JSON.parse(line).column_60, "far");
  await page.locator('button[title^="wide · Drag into the editor"]').click();
  await cell("near").waitFor();
  await page.locator("table.windowed").waitFor();
  assert.equal(await cell("far").count(), 0);
  await cell("near").click();
  await page.keyboard.press("End");
  await cell("far").waitFor();
  assert.equal(
    await cell("far").evaluate((node) => {
      const box = node.closest(".scroll").getBoundingClientRect();
      const { right, bottom } = node.getBoundingClientRect();
      return right <= box.right + 1 && bottom <= box.bottom + 1;
    }),
    true,
  );
  await page.keyboard.press("Enter");
  await cell("far").dblclick();
  assert.equal(await page.locator("td input, td textarea").count(), 0);
  await dialog().getByText("3 characters").waitFor();
  await closeDialog();
  assert.equal(await button("Insert row").isDisabled(), true);
  await snap("read-only-wide");
  await button("Dismiss export message").click();
}

async function production() {
  // Elsewhere, Run current is still immediate.
  await connect("scratch");
  await button("New query").first().click();
  await type("delete from notes where id = 2");
  await runCurrent();
  await page
    .getByText(/1 (row )?affected|1 affected/)
    .first()
    .waitFor();
  assert.equal(await dialog().count(), 0);

  await connect("orders");
  await page.locator(".tools .env-tag.env-production").waitFor();
  // Reads never ask.
  await type("select body from notes order by id");
  await runCurrent();
  await cell("second").waitFor();
  assert.equal(await dialog().count(), 0);
  const before = queries("orders").length;
  // An ordinary write is reviewed, even from Run current.
  await type("update notes set body = 'third' where id = 2");
  await runCurrent();
  await dialog().getByText("Orders live", { exact: true }).waitFor();
  await dialog().getByText("Production", { exact: true }).waitFor();
  assert.equal(await dialog().getByRole("textbox").count(), 0);
  assert.equal(queries("orders").length, before);
  await closeDialog();
  // So is one started from the command palette.
  await palette("Run current statement");
  await page.keyboard.press("Enter");
  await dialog().getByText("Orders live", { exact: true }).waitFor();
  assert.equal(queries("orders").length, before);
  await dialog().getByRole("button", { name: "Run on production" }).click();
  await dialog().waitFor({ state: "detached" });
  // One without a WHERE needs the name typed.
  await type("delete from notes");
  await runCurrent();
  const confirm = dialog().getByRole("button", { name: "Run on production" });
  const name = page.getByLabel("Connection name to confirm");
  await dialog()
    .getByText(/DELETE without WHERE/)
    .waitFor();
  assert.equal(await confirm.isDisabled(), true);
  await name.fill("Orders");
  await page.keyboard.press("Enter");
  assert.equal(await confirm.isDisabled(), true);
  assert.equal(queries("orders").length, before + 1);
  await snap("production-review");
  if (shots) {
    await page.emulateMedia({ colorScheme: "dark" });
    await snap("production-review-dark");
    await page.setViewportSize({ width: 390, height: 844 });
    await snap("production-review-narrow");
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "light" });
  }
  await name.fill("Orders live");
  await confirm.click();
  await dialog().waitFor({ state: "detached" });
  await type("select count(*) as remaining from notes");
  await runCurrent();
  await cell("0").waitFor();
}

async function recovery() {
  const banner = page.locator(".lost");
  const text = () => banner.innerText();
  await connect("billing");
  await table().click();
  await cell("first").waitFor();
  await button("New query").first().click();
  await type("select body as kept_result from notes");
  await runAll();
  await cell("second").waitFor();

  // Lost while a write was running inside a transaction.
  server.state = "open";
  await type("select 1 as probe, body from notes");
  await runAll();
  await page.locator(".transaction").first().waitFor();
  server.cut = "query";
  await type("update notes set body = 'maybe' where id = 1");
  await runCurrent();
  await banner.waitFor();
  assert.match(await text(), /Connection to Billing was lost/);
  assert.match(await text(), /open transaction was lost/i);
  assert.match(await text(), /may have completed/);
  assert.equal(await page.locator(".transaction").count(), 0);
  // The draft and the earlier rows are still there, and the state is named.
  assert.match(await editor().innerText(), /'maybe'/);
  await cell("second").waitFor();
  await label("billing").getByText("Connection lost").waitFor();
  assert.equal(await dialog().count(), 0);
  await snap("lost");
  // Nothing offers what needs the session, and each says why.
  for (const command of ["Run current statement", "Refresh schema"]) {
    const item = await palette(command);
    assert.equal(await item.getAttribute("aria-disabled"), "true", command);
    assert.match(await item.innerText(), /connection was lost/);
    await closeDialog();
  }
  await button("Export data").click();
  await dialog()
    .getByText(/connection was lost/)
    .waitFor();
  assert.equal(await button("Export full result").isDisabled(), true);
  assert.equal(await button("Export loaded rows").isEnabled(), true);
  await closeDialog();
  // Typing asks the lost session for nothing. The draft goes back after.
  const asked = sent.length;
  const draft = await editor().innerText();
  await editor().fill("select  from notes n where n.");
  await page.keyboard.press(mod + "+End");
  await page.keyboard.type("b", { delay: 30 });
  await page.waitForTimeout(400);
  assert.deepEqual(sent.slice(asked), []);
  await editor().fill(draft);
  await page.keyboard.press("Escape");
  if (shots) {
    await page.emulateMedia({ colorScheme: "dark" });
    await snap("lost-dark");
    await page.setViewportSize({ width: 390, height: 844 });
    await snap("lost-narrow");
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ colorScheme: "light" });
  }

  // Still unreachable: the reason stays in the banner, no dialog.
  const before = queries("billing").length;
  server.refuse = "Could not reach the server. Connection timed out.";
  await banner.getByRole("button", { name: "Reconnect" }).click();
  await banner.getByText(/Could not reconnect/).waitFor();
  assert.equal(await dialog().count(), 0);

  // The server wants the password again: only now does the dialog open.
  server.refuse = 'password authentication failed for user "demo"';
  await banner.getByRole("button", { name: "Reconnect" }).click();
  await dialog()
    .getByText(/password authentication failed/)
    .waitFor();
  await page.keyboard.press("Escape");
  await dialog().waitFor({ state: "detached" });
  await banner.waitFor();

  // One click reconnects, and nothing is run again.
  server.refuse = null;
  await banner.getByRole("button", { name: "Reconnect" }).click();
  await banner.waitFor({ state: "detached" });
  await label("billing").locator(".dot:not(.off)").waitFor();
  assert.equal(queries("billing").length, before);
  assert.match(await editor().innerText(), /'maybe'/);
  await cell("second").waitFor();
  await page
    .locator('.tabs [aria-label="notes"][aria-description="Billing"]')
    .first()
    .click();
  await cell("first").waitFor();
  await page.locator('[aria-label="Insert row"]:enabled').waitFor();

  // Lost before sending: the table keeps its rows and turns off changes.
  server.dead = true;
  await button("New query").first().click();
  await type("delete from notes where id = 1");
  await runCurrent();
  await banner.waitFor();
  assert.match(await text(), /was not sent/);
  assert.doesNotMatch(await text(), /transaction|may have completed/i);
  await page
    .locator('.tabs [aria-label="notes"][aria-description="Billing"]')
    .first()
    .click();
  await cell("first").waitFor();
  assert.equal(await button("Insert row").isDisabled(), true);
  assert.match(
    await button("Insert row").getAttribute("title"),
    /Reconnect to make changes/,
  );
}

async function main() {
  const browser = await chromium.launch({
    channel: process.platform === "win32" ? "msedge" : "chrome",
  });
  try {
    for (const name of ["scratch", "ledger", "orders", "billing"])
      await create(name);
    const errors = await launch(browser);
    await readOnly();
    console.log("Read only connections passed");
    await production();
    console.log("Production write review passed");
    await recovery();
    console.log("Lost connections and one-click reconnect passed");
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
