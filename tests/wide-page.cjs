// Opens the bundled UI on a stand-in bridge that answers inside the page, so
// grid tests and timings need no Rust build and every build sees the same
// data. `wide` is a table (id is its key); any query returns 300 wide rows.
const path = require("node:path");

function bridge(width) {
  const columns = ["id"];
  for (let c = 1; c < width; c++) columns.push("column_" + c);
  const cell = (r, c) =>
    c % 3 === 1
      ? String(r * (c + 1))
      : c % 7 === 0
        ? null
        : "value " + c + " " + "x".repeat((r * c) % 9) + r;
  const edits = new Map();
  const row = (r) =>
    columns.map(
      (name, c) => edits.get(r + name) ?? (c ? cell(r, c) : String(r)),
    );
  const rows = (from, count) =>
    Array.from({ length: count }, (_, i) => row(from + i + 1));
  const fields = columns.map((name, c) => [
    name,
    c === 0 || c % 3 === 1 ? "integer" : "text",
    c ? "0" : "1",
  ]);
  const target = "main.wide";
  const answers = {
    sample: () => null,
    catalog: () => ({ rows: [["wide", "table"]] }),
    query: () => ({
      columns,
      rows: rows(0, 300),
      truncated: false,
      affected: 0,
    }),
    page: ({ offset }) => ({
      columns,
      rows: rows(offset, 100),
      truncated: true,
      affected: 0,
      fields,
      target,
    }),
    edit({ keys, column, value }) {
      edits.set(keys[0][1] + column, value);
      return { affected: 1 };
    },
    scope: () => "main",
    transaction: () => null,
  };
  window.sent = [];
  window.ipc = {
    postMessage(raw) {
      const message = JSON.parse(raw);
      window.sent.push(message);
      setTimeout(() =>
        window.receive({
          id: message.id,
          data: answers[message.op]?.(message) ?? null,
          ms: 1,
        }),
      );
    },
  };
}

// `root` is a saved build holding index.html, app.js and app.css.
module.exports = async function openWide(browser, { width, root, init } = {}) {
  const page = await browser.newPage({
    viewport: { width: 1380, height: 860 },
    colorScheme: "light",
  });
  const errors = [];
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.context().setOffline(true);
  await page.route("**/*", (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    const file = name || "index.html";
    if (!["index.html", "app.js", "app.css"].includes(file)) {
      errors.push("Unexpected request for " + name);
      return route.abort();
    }
    return route.fulfill({
      path: root
        ? path.join(root, file)
        : (file === "index.html" ? "ui/" : "dist/") + file,
    });
  });
  await page.addInitScript(bridge, width);
  if (init) await page.addInitScript(init);
  await page.goto("https://strata.test/");
  await page
    .locator("tbody tr")
    .first()
    .waitFor()
    .catch((e) => {
      throw errors.length ? Error(errors.join("\n")) : e;
    });
  return { page, errors };
};
