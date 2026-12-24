// Wide-result and typing costs in an offline browser. Compares a saved build
// in target/perf-base with dist/ when run with --compare. Each trial gets a
// fresh page, and the build order alternates. No Rust build is needed.
//   node tests/grid-bench.cjs --compare --trials 7 --columns 100
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const openWide = require("./wide-page.cjs");
const arg = (name, fallback) => {
  const at = process.argv.indexOf("--" + name);
  return at < 0 ? fallback : Number(process.argv[at + 1]);
};
const trials = arg("trials", 7);
const width = arg("columns", 100);
const builds = process.argv.includes("--compare")
  ? ["before", "after"]
  : ["after"];

// Runs in the page. `until` times an action to the expected DOM state with
// layout resolved. `steps` spreads repeated input over frames; the cost per
// step comes from the browser's own main-thread counters, so it includes
// style, layout and work React schedules for later, but no idle time.
function hooks() {
  const layout = () => document.querySelector(".scroll")?.scrollWidth;
  const frame = () =>
    new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
  window.steps = async (count, act) => {
    for (let i = 0; i < count; i++) {
      act(i);
      await frame();
    }
    await frame();
  };
  window.until = async (act, done) => {
    if (act) await frame();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error("Timeout: " + done)), 15000);
      const observer = new MutationObserver(() => {
        if (!done()) return;
        observer.disconnect();
        clearTimeout(timer);
        layout();
        resolve(performance.now() - start);
      });
      observer.observe(document, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
      });
      const start = act ? performance.now() : 0;
      act?.();
    });
  };
  window.ready = window.until(null, () => document.querySelector("tbody tr"));
}

async function trial(browser, build) {
  const { page, errors } = await openWide(browser, {
    width,
    root: build === "before" ? "target/perf-base" : null,
    init: hooks,
  });
  try {
    const startup = await page.evaluate(() => window.ready);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Performance.enable");
    const busy = async () => {
      const { metrics } = await cdp.send("Performance.getMetrics");
      return ["ScriptDuration", "LayoutDuration", "RecalcStyleDuration"].reduce(
        (sum, name) => sum + 1000 * metrics.find((m) => m.name === name).value,
        0,
      );
    };
    // Main-thread milliseconds per step.
    const perStep = async (count, act) => {
      const before = await busy();
      await page.evaluate(act, count);
      return ((await busy()) - before) / count;
    };
    const type = () =>
      perStep(20, (count) => {
        document.querySelector(".cm-content").focus();
        return window.steps(count, () =>
          document.execCommand("insertText", false, "x"),
        );
      });
    await page.locator(".cm-content").fill("select * from wide");
    const run = await page.evaluate(() =>
      window.until(
        () => document.querySelector(".editor .primary").click(),
        () =>
          window.sent.filter((m) => m.op === "query").length > 1 &&
          !document.querySelector("tbody[inert]"),
      ),
    );
    const cells = await page.locator("tbody td").count();
    const typing = await type();
    // Sweeps a block over 12 rows and 500 pixels of columns.
    const drag = await perStep(16, async (count) => {
      const box = document.querySelector(".scroll").getBoundingClientRect();
      const [x, y] = [box.left + 80, box.top + 60];
      const fire = (type, x, y) =>
        document
          .elementFromPoint(x, y)
          .dispatchEvent(
            new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }),
          );
      fire("mousedown", x, y);
      await window.steps(count, (i) =>
        fire("mousemove", x + (i % 2 ? 460 : 160) + i, y + 30 + (i % 8) * 33),
      );
      fire("mouseup", x + 100, y + 60);
    });
    const arrow = await perStep(15, (count) => {
      document.querySelector("tbody td:nth-child(3)").focus();
      return window.steps(count, () =>
        document.activeElement.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "ArrowDown",
            bubbles: true,
            cancelable: true,
          }),
        ),
      );
    });
    const sort = await page.evaluate(async () => {
      const heading = document.querySelector("thead th:nth-child(2)");
      const sorted = (way) =>
        window.until(
          () => heading.querySelector("button").click(),
          () => heading.getAttribute("aria-sort") === way,
        );
      await sorted("ascending");
      return sorted("descending");
    });
    const resize = await perStep(12, async (count) => {
      const handle = document.querySelector(
        "thead th:nth-child(3) .col-resize",
      );
      handle.setPointerCapture = () => {};
      const { left } = handle.getBoundingClientRect();
      const fire = (type, x) =>
        handle.dispatchEvent(
          new PointerEvent(type, { bubbles: true, clientX: x }),
        );
      fire("pointerdown", left);
      await window.steps(count, (i) => fire("pointermove", left + 10 + i * 5));
      fire("pointerup", left);
    });
    // One wheel notch sideways per frame.
    const scroll = await perStep(20, (count) =>
      window.steps(count, () =>
        document
          .querySelector(".scroll")
          .scrollBy({ left: 100, behavior: "instant" }),
      ),
    );
    const next = await page.evaluate(() =>
      window.until(
        () => document.querySelector('[title="Next page"]').click(),
        () => document.querySelector("tbody td").textContent === "101",
      ),
    );
    await cdp.send("HeapProfiler.collectGarbage");
    const heapMiB = (await cdp.send("Runtime.getHeapUsage")).usedSize / 1048576;
    // The same keys with 1 MB of drafts open in 20 tabs.
    await page.evaluate(() => {
      window.addEventListener("pagehide", () => {
        const tabs = Array.from({ length: 20 }, (_, i) => ({
          id: String(i + 1),
          db: "sample",
          title: "Query " + (i + 1),
          sql: i < 19 ? "select 1; -- draft\n".repeat(2900) : "select 1;",
        }));
        localStorage.setItem(
          "session",
          JSON.stringify({ tabs, current: "20" }),
        );
      });
    });
    await page.reload();
    await page.locator(".cm-content").waitFor();
    assert.equal(await page.locator(".strip button[aria-pressed]").count(), 20);
    const typingDrafts = await type();
    assert.deepEqual(errors, []);
    return {
      startup,
      run,
      next,
      sort,
      resize,
      drag,
      arrow,
      scroll,
      typing,
      typingDrafts,
      heapMiB,
      cells,
    };
  } finally {
    await page.close();
  }
}

async function main() {
  const browser = await chromium.launch({
    channel: process.platform === "win32" ? "msedge" : "chrome",
  });
  try {
    const runs = { before: [], after: [] };
    for (let i = 0; i <= trials; i++)
      for (const build of i % 2 ? [...builds].reverse() : builds) {
        const result = await trial(browser, build);
        if (i) runs[build].push(result);
      }
    const out = { browser: browser.version(), width, trials };
    for (const build of builds)
      out[build] = Object.fromEntries(
        Object.keys(runs[build][0]).map((key) => {
          const all = runs[build].map((r) => r[key]).sort((a, b) => a - b);
          const f = (n) => Number(n.toFixed(2));
          return [
            key,
            `${f(all[all.length >> 1])} (${f(all[0])}-${f(all.at(-1))})`,
          ];
        }),
      );
    console.log(JSON.stringify(out, null, 2));
  } finally {
    await browser.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
