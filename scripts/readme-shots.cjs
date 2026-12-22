// Captures the README screenshots from the real interface and Rust fixture.
// Usage: npm run build && cargo build --bin fixture && node scripts/readme-shots.cjs
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");

const OUT = path.join(__dirname, "..", "docs", "media", "readme");
const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 390, height: 844 };
const mod = process.platform === "win32" ? "Control" : "Meta";

async function boot(browser, { viewport, colorScheme }) {
  const db = spawn(require("../tests/fixture-path.cjs"), [], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const page = await browser.newPage({
    viewport,
    colorScheme,
    deviceScaleFactor: 2,
  });
  page.setDefaultTimeout(8000);
  await page.context().setOffline(true);
  await page.exposeFunction("bridge", (raw) => {
    const { op, id } = JSON.parse(raw);
    const stub = {
      checkupdate: { data: null },
      dragWindow: null,
      zoomWindow: null,
    };
    if (op in stub) {
      if (stub[op])
        page.evaluate((v) => window.receive(v), { id, ...stub[op] });
      return;
    }
    db.stdin.write(raw + "\n");
  });
  require("readline")
    .createInterface({ input: db.stdout })
    .on("line", (raw) =>
      page.evaluate((v) => window.receive(v), JSON.parse(raw)).catch(() => {}),
    );
  await page.addInitScript(() => {
    window.ipc = { postMessage: window.bridge };
  });
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.host !== "strata.test") return route.abort();
    const file = url.pathname;
    return route.fulfill({
      path: file === "/" ? "ui/index.html" : "dist" + file,
    });
  });
  await page.goto("https://strata.test/");
  await page.getByText("Olivia Bennett", { exact: true }).waitFor();
  return { page, db };
}

const btn = (page, name) => page.getByRole("button", { name, exact: true });

async function snap(page, name) {
  await page.mouse.move(1, 1);
  await page.waitForTimeout(250);
  await page.screenshot({
    animations: "disabled",
    path: path.join(OUT, name + ".png"),
  });
  console.log("saved", name);
}

async function openTable(page, table) {
  await page.locator(`aside [title="${table}"]`).click();
  await page.locator("tbody tr").first().waitFor();
}

const HISTORY = [
  "select status, count(*) as orders from orders group by status;",
  "select * from customer_spend order by 2 desc limit 10;",
  "select name, city from customers where status = 'pending';",
  "select * from monthly_sales;",
];

async function seedHistory(page) {
  await btn(page, "Query 1").click();
  const editor = page.locator(".cm-content");
  for (const sql of HISTORY) {
    await editor.fill(sql);
    await page.keyboard.press(mod + "+Enter");
    await page.locator("tbody tr").first().waitFor();
    await page.waitForTimeout(150);
  }
}

async function desktop(browser, scheme) {
  const { page, db } = await boot(browser, {
    viewport: DESKTOP,
    colorScheme: scheme,
  });
  try {
    await snap(page, `query-${scheme}`);
    await openTable(page, "orders");
    await snap(page, `table-${scheme}`);
    if (scheme === "light") {
      await page.locator('aside [title="orders"]').click({ button: "right" });
      await page.locator("dialog.relation-menu").waitFor();
      await snap(page, "table-menu");
      await btn(page, "Open structure").click();
      await page.getByRole("region", { name: "DDL" }).waitFor();
      await snap(page, "structure");
      await seedHistory(page);
      await btn(page, "Query history").first().click();
      await page.getByLabel("Search history").waitFor();
      await snap(page, "history");
      await page.keyboard.press("Escape");
      await page.keyboard.press(mod + "+,");
      await page.getByLabel("Interface zoom").waitFor();
      await snap(page, "settings");
      await page.keyboard.press("Escape");
      await btn(page, "New connection").first().click();
      await page.getByRole("button", { name: "PostgreSQL" }).first().click();
      await page.getByText("Connect through SSH").click();
      await page.getByLabel("Connection name").fill("Analytics replica");
      await snap(page, "connect");
    }
  } finally {
    await page.close();
    db.kill();
  }
}

async function mobile(browser) {
  const { page, db } = await boot(browser, {
    viewport: MOBILE,
    colorScheme: "dark",
  });
  try {
    await snap(page, "mobile-query");
    await btn(page, "Show sidebar").click();
    await snap(page, "mobile-sidebar");
  } finally {
    await page.close();
    db.kill();
  }
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({
    channel: process.platform === "win32" ? "msedge" : "chrome",
  });
  try {
    await desktop(browser, "light");
    await desktop(browser, "dark");
    await mobile(browser);
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
