// Browser journey for SSH tunnel profiles. The page runs offline against the
// real Rust fixture for the sample database. Every SSH-related request is
// answered by a stub here, so no SSH or database server is contacted.
// Screenshots go to screenshots/ssh-*.png.
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const readline = require("node:readline");

const SECRET = "not-a-real-ssh-password";
const DB_PASSWORD = "not-a-real-db-password";
// A syntactically valid ed25519 public key made of filler bytes.
const KEY = (() => {
  const name = Buffer.from("ssh-ed25519");
  const len = (n) => Buffer.from([0, 0, 0, n]);
  const blob = Buffer.concat([len(11), name, len(32), Buffer.alloc(32, 7)]);
  return blob.toString("base64");
})();
const FINGERPRINT =
  "SHA256:" +
  require("node:crypto")
    .createHash("sha256")
    .update(Buffer.from(KEY, "base64"))
    .digest("base64")
    .replace(/=+$/, "");

const db = spawn(require("./fixture-path.cjs"), [], {
  stdio: ["pipe", "pipe", "inherit"],
});

async function main() {
  fs.mkdirSync("screenshots", { recursive: true });
  const browser = await chromium.launch({
    channel: process.platform === "win32" ? "msedge" : "chrome",
    // Slow enough to follow when recording.
    slowMo: process.env.QUERYDECK_VIDEO ? 300 : 0,
  });
  try {
    // QUERYDECK_VIDEO=<dir> also records the journey, for pull requests.
    const video = process.env.QUERYDECK_VIDEO;
    const page = await browser.newPage({
      viewport: { width: 1380, height: 860 },
      colorScheme: "light",
      ...(video
        ? { recordVideo: { dir: video, size: { width: 1380, height: 860 } } }
        : {}),
    });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.context().setOffline(true);
    await page.route("**/*", (route) => route.abort());
    const sent = [];
    const reply = (value) =>
      page.evaluate((v) => window.receive(v), value).catch(console.error);
    let trusted = false;
    await page.exposeFunction("bridge", (raw) => {
      const message = JSON.parse(raw);
      const { op, id, db: target } = message;
      const tunnelled = message.ssh || op === "sshhostkey";
      const stubbed = target?.startsWith("db-") || tunnelled;
      if (!stubbed) return db.stdin.write(raw + "\n");
      sent.push(message);
      if (op === "sshhostkey")
        return reply({
          id,
          data: {
            keys: [{ type: "ssh-ed25519", key: KEY, fingerprint: FINGERPRINT }],
          },
        });
      if ((op === "test" || op === "open") && !message.ssh.hostKey)
        return reply({
          id,
          error:
            "Unknown SSH host key. Compare its fingerprint with one from the server administrator before trusting it.",
        });
      if (op === "test") {
        trusted = message.ssh.hostKey === `ssh-ed25519 ${KEY}`;
        return reply({ id, ms: 38, data: { version: "PostgreSQL 17 (stub)" } });
      }
      if (op === "scope") return reply({ id, data: "orders · public" });
      if (op === "catalog")
        return reply({
          id,
          data: {
            columns: ["name", "type"],
            rows: [],
            affected: 0,
            truncated: false,
          },
        });
      return reply({ id, data: null });
    });
    readline
      .createInterface({ input: db.stdout })
      .on("line", (raw) => reply(JSON.parse(raw)));
    await page.addInitScript(() => {
      window.ipc = { postMessage: window.bridge };
    });
    await page.route("https://strata.test/**", (route) => {
      const file = new URL(route.request().url()).pathname;
      if (!["/", "/app.js", "/app.css"].includes(file)) return route.abort();
      return route.fulfill({
        path: file === "/" ? "ui/index.html" : "dist" + file,
      });
    });
    await page.goto("https://strata.test/");
    await page.getByText("Olivia Bennett", { exact: true }).waitFor();
    const dialog = page.locator("dialog");
    const button = (name) => dialog.getByRole("button", { name, exact: true });
    const snap = async (name, target = dialog) => {
      await page.mouse.move(1, 1);
      await target.screenshot({
        animations: "disabled",
        path: `screenshots/ssh-${name}.png`,
      });
    };

    await page
      .getByRole("button", { name: "New connection", exact: true })
      .click();
    await button("PostgreSQL").click();
    await dialog.getByLabel("Host", { exact: true }).fill("db.internal");
    await dialog.getByLabel("Database", { exact: true }).fill("orders");
    await dialog.getByLabel("User", { exact: true }).fill("analyst");
    await dialog.getByLabel("Password", { exact: true }).fill(DB_PASSWORD);
    await dialog.getByLabel("Connect through SSH").check();
    await dialog.getByLabel("SSH host").fill("bastion.example.com");
    await dialog.getByLabel("SSH user").fill("deploy");
    await dialog.getByLabel("SSH password").fill(SECRET);
    await dialog
      .locator(".connect-body")
      .evaluate((e) => (e.scrollTop = e.scrollHeight));
    await snap("fields");

    // An unknown host key is never trusted silently.
    await button("Test connection").click();
    await dialog.getByText(FINGERPRINT, { exact: false }).waitFor();
    assert.ok(!trusted);
    await snap("trust");
    await button("Trust and test").click();
    await dialog.getByText(/Connection successful/).waitFor();
    assert.ok(trusted, "the confirmed key is sent with the retry");
    await dialog.getByText("Trusted host key").waitFor();
    await dialog
      .locator(".connect-body")
      .evaluate((e) => (e.scrollTop = e.scrollHeight));
    await snap("trusted");

    // Key sign-in, then connect. The secret travels only in the request.
    await button("Key file").click();
    await dialog
      .getByLabel("Private key", { exact: true })
      .fill("/Users/you/.ssh/id_ed25519");
    await dialog
      .locator(".connect-body")
      .evaluate((e) => (e.scrollTop = e.scrollHeight));
    await snap("key");
    await button("Password").click();
    await dialog.getByLabel("SSH password").fill(SECRET);
    await button("Connect").click();
    await dialog.waitFor({ state: "detached" });
    const opened = sent.find((m) => m.op === "open" && m.ssh?.hostKey);
    assert.equal(opened.ssh.secret, SECRET);
    assert.equal(opened.ssh.host, "bastion.example.com");
    const stored = await page.evaluate(() => localStorage.getItem("profiles"));
    assert.ok(stored.includes(KEY), "the confirmed host key is kept");
    assert.ok(!stored.includes(SECRET), "the SSH password is never stored");
    assert.ok(
      !stored.includes(DB_PASSWORD),
      "the database password is never stored",
    );

    // Dark theme and a narrow window.
    await page
      .getByRole("button", { name: "Switch theme", exact: true })
      .click();
    await page
      .getByRole("button", { name: "New connection", exact: true })
      .click();
    await button("MySQL").click();
    await dialog.getByLabel("Connect through SSH").check();
    await button("SSH agent").click();
    await dialog
      .locator(".connect-body")
      .evaluate((e) => (e.scrollTop = e.scrollHeight));
    await snap("dark");
    await page.setViewportSize({ width: 390, height: 844 });
    await dialog.locator(".connect-body").evaluate((e) => (e.scrollTop = 380));
    await snap("mobile", page);

    // An RDS host connects through SSH without choosing a CA certificate.
    const rdsHost = "main-db.c0example.us-east-1.rds.amazonaws.com";
    const fillRds = async () => {
      await dialog.getByLabel("Host", { exact: true }).fill(rdsHost);
      await dialog.getByLabel("Database", { exact: true }).fill("orders");
      await dialog.getByLabel("User", { exact: true }).fill("analyst");
      await dialog.getByLabel("SSH host").fill("bastion.example.com");
      await dialog.getByLabel("SSH user").fill("deploy");
    };
    await fillRds();
    await dialog
      .getByPlaceholder("Amazon RDS certificates included")
      .scrollIntoViewIfNeeded();
    await snap("rds-mobile", page);
    await page.setViewportSize({ width: 1380, height: 860 });
    const showCa = () =>
      dialog
        .getByLabel("Host", { exact: true })
        .evaluate((e) => e.scrollIntoView({ block: "start" }));
    await showCa();
    await snap("rds-dark");
    await button("Cancel").click();
    await page
      .getByRole("button", { name: "Switch theme", exact: true })
      .click();
    await page
      .getByRole("button", { name: "New connection", exact: true })
      .click();
    await button("MySQL").click();
    await dialog.getByLabel("Connect through SSH").check();
    await button("SSH agent").click();
    await fillRds();
    await showCa();
    await snap("rds-light");
    await button("Test connection").click();
    await dialog.getByText(FINGERPRINT, { exact: false }).waitFor();
    await button("Trust and test").click();
    await dialog.getByText(/Connection successful/).waitFor();
    const tested = sent.findLast((m) => m.op === "test");
    assert.ok(tested.url.includes(rdsHost));
    assert.ok(!tested.ca, "no CA file is needed for RDS");
    await showCa();
    await snap("rds-tested");
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    db.kill();
  }
}

main().catch((error) => {
  console.error(error);
  db.kill();
  process.exit(1);
});
