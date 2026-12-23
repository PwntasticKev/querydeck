// Offline desktop UI proxy. Each trial gets an isolated page and Rust process.
// Optionally compare with a saved build in target/perf-base using --compare.
const { chromium } = require("playwright");
const { spawn, execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { createInterface } = require("node:readline");
const path = require("node:path");
const assert = require("node:assert/strict");
const flow = process.argv.includes("--flow");
const workspace = flow || process.argv.includes("--ui");
const actions = process.argv.includes("--actions");
const compare =
  workspace ||
  actions ||
  process.argv.includes("--compare") ||
  process.argv.includes("--daily");
const baseline = flow
  ? "target/flow-base"
  : workspace
    ? "target/ui-base"
    : actions
      ? "target/actions-base"
      : process.argv.includes("--daily")
        ? "target/daily-base"
        : "target/perf-base";
const asset = (root, name) =>
  root
    ? path.join(root, name)
    : (name === "index.html" ? "ui/" : "dist/") + name;
const setup = [
  "create table events(id integer primary key, account text, region text, amount integer, created text, item text, category text, qty integer, note text, status text, owner text, code text)",
  `with recursive nums(i) as (values(1) union all select i+1 from nums where i<100000)
  insert into events select i, 'Account '||i,'region '||(i%20),i*23,'2026-01-01','item '||i,'category '||(i%5),i%13,'delivery '||i,'active','Owner '||i,printf('%08d',i) from nums`,
  ...Array.from(
    { length: 500 },
    (_, i) =>
      "create table dataset_" + i + "(id integer primary key, value text)",
  ),
].join(";");

// Runs in the page before the app. End each sample at the expected DOM state
// with layout resolved, excluding browser automation and frame scheduling.
function hooks() {
  window.ipc = { postMessage: window.bridge };
  const get = (selector) => document.querySelector(selector);
  const first = () => get("tbody tr td:nth-child(2)")?.textContent;
  const account = () => get("tbody tr td:nth-child(3)")?.textContent;
  const done = {
    startup: () => account() === "Olivia Bennett",
    catalog: () => get('[title^="dataset_499 · "]'),
    columns: () => document.querySelectorAll("aside .field").length === 12,
    refresh: () => get('[title^="dataset_499 · "]') && !get("aside .field"),
    point: () => first() === "72345",
    large: () =>
      first() === "100000" &&
      get(".grid footer")?.textContent.includes("1,000 rows"),
    next: () => first() === "99900",
    edit: () => get("textarea.cell-input"),
    save: () => account() === "Updated" && !get("textarea.cell-input"),
    sort: () => first() === "99001",
    browse: () => first() === "1" && get('[title="Refresh rows"]'),
    page: () => first() === "101",
    restore: () =>
      !!get(".cm-content") &&
      !!get("tbody tr") &&
      !get('[title="Refresh rows"]'),
  };
  window.measure = (metric, selector) =>
    new Promise((resolve, reject) => {
      const finish = () => {
        if (!done[metric]()) return;
        observer.disconnect();
        clearTimeout(timer);
        document.body.getBoundingClientRect();
        resolve(performance.now() - start);
      };
      const observer = new MutationObserver(finish);
      const timer = setTimeout(() => {
        observer.disconnect();
        reject(
          Error(
            "Timeout measuring " +
              metric +
              " at " +
              first() +
              " " +
              get(".grid footer")?.textContent,
          ),
        );
      }, 8000);
      observer.observe(document, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
      });
      const start = selector ? performance.now() : 0;
      if (selector) get(selector).click();
    });
  window.readyMs = window.measure("startup");
}

async function trial(browser, root) {
  const page = await browser.newPage({
    viewport: { width: 1380, height: 860 },
    colorScheme: "light",
  });
  const db = spawn(
    root ? path.resolve(root, "fixture") : require("./fixture-path.cjs"),
    [],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  const exit = once(db, "exit");
  const errors = [];
  try {
    page.setDefaultTimeout(6000);
    await page.context().setOffline(true);
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (
        url.origin !== "https://strata.test" ||
        !["/", "/app.js", "/app.css"].includes(url.pathname)
      ) {
        errors.push("Unexpected request");
        return route.abort();
      }
      return route.fulfill({
        path: asset(root, url.pathname.slice(1) || "index.html"),
      });
    });
    await page.exposeFunction("bridge", (raw) => {
      const msg = JSON.parse(raw);
      assert.equal(msg.db, "sample");
      assert.ok(!["open", "test"].includes(msg.op));
      db.stdin.write(raw + "\n");
    });
    createInterface({ input: db.stdout }).on("line", (line) => {
      const reply = JSON.parse(line);
      if (reply.error) errors.push(reply.error);
      page
        .evaluate((r) => window.receive(r), reply)
        .catch((e) => errors.push(e.message));
    });
    await page.addInitScript(hooks);
    await page.goto("https://strata.test/");
    const startup = await page.evaluate(() => window.readyMs);
    await page.evaluate(
      (sql) =>
        new Promise((resolve, reject) => {
          const receive = window.receive;
          window.receive = (r) => {
            if (r.id !== 99999) return receive(r);
            window.receive = receive;
            if (r.error) reject(Error(r.error));
            else resolve();
          };
          window.ipc.postMessage(
            JSON.stringify({ id: 99999, op: "query", db: "sample", sql }),
          );
        }),
      setup,
    );
    async function click(metric, selector) {
      return page.evaluate(
        async ([metric, selector]) => {
          await new Promise(requestAnimationFrame);
          return window.measure(metric, selector);
        },
        [metric, selector],
      );
    }
    const catalog = await click("catalog", '[title="Refresh schema"]');
    const columns = await click("columns", '[aria-label="Columns of events"]');
    const refresh = await click("refresh", '[title="Refresh schema"]');
    const editor = page.locator(".cm-content");
    await editor.fill("select * from events where id = 72345");
    const point = await click("point", ".editor .primary");
    await editor.fill("select * from events order by id desc");
    const large = await click("large", ".editor .primary");
    const cells = await page.locator("td").count();
    assert.equal(cells, 1300);
    const next = await click("next", '[title="Next page"]');
    const edit = await click("edit", "tbody td[data-editable]");
    await page.locator("textarea.cell-input").fill("Updated");
    const save = await click("save", '[aria-label="Save change"]');
    const sort = await click("sort", "th:nth-child(2) button");
    const browse = await click("browse", 'aside button[title^="events · "]');
    const pageMs = await click("page", '[title="Next page"]');
    const restore = workspace
      ? await click("restore", ".strip > div:first-child > button")
      : undefined;
    assert.deepEqual(errors, []);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("HeapProfiler.collectGarbage");
    const heapMiB = (await cdp.send("Runtime.getHeapUsage")).usedSize / 1048576;
    const rssMiB =
      Number(execFileSync("ps", ["-o", "rss=", "-p", String(db.pid)])) / 1024;
    return {
      startup,
      catalog,
      columns,
      refresh,
      point,
      large,
      next,
      edit,
      save,
      sort,
      browse,
      pageMs,
      restore,
      heapMiB,
      rssMiB,
    };
  } finally {
    db.stdin.end();
    await exit;
    await page.close();
  }
}
function summarize(runs) {
  const median = Object.fromEntries(
    Object.keys(runs[0]).map((key) => [
      key,
      runs.map((r) => r[key]).sort((a, b) => a - b)[
        Math.floor(runs.length / 2)
      ],
    ]),
  );
  return { median, runs };
}

async function main() {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const builds = compare ? ["before", "after"] : ["after"];
    const results = { before: [], after: [] };
    // Alternate order to reduce effects of background load or warming.
    for (let i = 0; i <= 11; i++) {
      for (const build of i % 2 ? [...builds].reverse() : builds) {
        const run = await trial(browser, build === "before" ? baseline : null);
        if (i > 0) results[build].push(run);
      }
    }
    const metrics = Object.fromEntries(
      builds.map((build) => [build, summarize(results[build])]),
    );
    console.log(
      JSON.stringify({ chrome: browser.version(), ...metrics }, null, 2),
    );
  } finally {
    await browser.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
