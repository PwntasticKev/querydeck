const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "strata-ui-"));
const db = spawn("target/debug/fixture", [], {
  stdio: ["pipe", "pipe", "inherit"],
});
async function main() {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage({
      viewport: { width: 1380, height: 860 },
      colorScheme: "light",
    });
    page.setDefaultTimeout(5000);
    page.on("pageerror", (e) => console.error(e));
    await page.exposeFunction("bridge", (raw) => {
      db.stdin.write(raw + "\n");
    });
    require("readline")
      .createInterface({ input: db.stdout })
      .on("line", (raw) =>
        page
          .evaluate((v) => window.receive(v), JSON.parse(raw))
          .catch(console.error),
      );
    await page.addInitScript(() => {
      window.ipc = { postMessage: window.bridge };
    });
    await page.route("https://strata.test/**", (route) => {
      const file = new URL(route.request().url()).pathname;
      return route.fulfill({
        path: file === "/" ? "ui/index.html" : "dist" + file,
      });
    });
    await page.goto("https://strata.test/");
    const cdp = await page.context().newCDPSession(page);
    await page.getByText("Olivia Bennett", { exact: true }).waitFor();
    await page.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const receive = window.receive;
          window.receive = (r) => {
            if (r.id !== 99999) return receive(r);
            window.receive = receive;
            if (r.error) reject(Error(r.error));
            else resolve();
          };
          window.ipc.postMessage(
            JSON.stringify({
              db: "sample",
              op: "query",
              id: 99999,
              sql: `
      create table events(id integer primary key, account text, region text, amount integer, created text, item text, category text, qty integer, note text, status text, owner text, code text);
      with recursive nums(i) as (values(1) union all select i+1 from nums where i<100000)
      insert into events select i, 'Account '||i,'region '||(i%20),i*23,'2026-01-01','item '||i,'category '||(i%5),i%13,'delivery '||i,'active','Owner '||i,printf('%08d',i) from nums;`,
            }),
          );
        }),
    );
    const editor = page.locator(".cm-content");
    await editor.fill("select * from events order by id desc");
    const measure = async () =>
      page.evaluate(async () => {
        const paint = () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(done)),
          );
        const start = performance.now();
        document.querySelector(".editor .primary").click();
        while (
          document.querySelector("tbody tr td:nth-child(2)")?.textContent !==
          "100000"
        ) {
          if (performance.now() - start > 5000)
            throw Error("Expected newest event");
          await new Promise((done) => requestAnimationFrame(done));
        }
        await paint();
        const rendered = performance.now();
        document.querySelector("th:nth-child(2) button").click();
        await paint();
        if (
          document.querySelector("tbody tr td:nth-child(2)").textContent !==
          "99001"
        )
          throw Error("Sort did not include all 1,000 rows");
        return {
          runMs: rendered - start,
          sortMs: performance.now() - rendered,
          cells: document.querySelectorAll("td").length,
        };
      });
    await measure();
    const runs = [];
    for (let i = 0; i < 7; i++) {
      const data = await measure();
      await cdp.send("HeapProfiler.collectGarbage");
      const heap = (await cdp.send("Runtime.getHeapUsage")).usedSize / 1048576;
      const rss =
        Number(
          require("child_process")
            .execFileSync("ps", ["-o", "rss=", "-p", String(db.pid)])
            .toString()
            .trim(),
        ) / 1024;
      runs.push({ ...data, heapMiB: heap, rustRssMiB: rss });
    }
    const median = Object.fromEntries(
      Object.keys(runs[0]).map((k) => [
        k,
        runs.map((r) => r[k]).sort((a, b) => a - b)[3],
      ]),
    );
    console.log(
      JSON.stringify({ chrome: browser.version(), median, runs }, null, 2),
    );
  } finally {
    await browser.close();
  }
}
main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    db.stdin.end();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
