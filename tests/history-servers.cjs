// Called only by servers.sh. Supply ephemeral credentials directly to the
// fixture, never to a browser field, a saved profile or a screenshot.
const assert = require("node:assert/strict");
const defaults = [
  ["PostgreSQL", "Warehouse", "postgres", "postgresql", "postgres"],
  ["MySQL", "Store operations", "mysql", "mysql", "root"],
];
function fixtures() {
  const password = process.env.STRATA_TEST_PASSWORD;
  assert.ok(/^[a-f0-9]{40}$/.test(password));
  return defaults.map(([engine, name, key, scheme, user]) => {
    const port = Number(process.env["STRATA_" + key + "_PORT"]);
    assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
    return {
      engine,
      name,
      port,
      user,
      url:
        scheme +
        "://" +
        user +
        ":@127.0.0.1:" +
        port +
        "/strata_test?sslmode=require",
      password,
    };
  });
}
exports.authorize = (message) => {
  const source = fixtures().find((p) => p.url === message.url);
  if (!source || message.op !== "open") return;
  return {
    ...message,
    url: source.url.replace(":@", ":" + source.password + "@"),
    ca: process.env.STRATA_TEST_CA,
  };
};
exports.check = async ({
  page,
  btn,
  snap,
  choose,
  runSql,
  expectConnection,
  operations,
}) => {
  const dialog = page.locator("dialog");
  const active = page.locator(".connection-text");
  for (const p of fixtures()) {
    await btn("New connection").click();
    await dialog.getByRole("button", { name: p.engine, exact: true }).click();
    for (const [key, value] of Object.entries({
      name: p.name,
      host: "127.0.0.1",
      port: p.port,
      database: "strata_test",
      user: p.user,
    }))
      await dialog.locator('input[name="' + key + '"]').fill(String(value));
    await btn("Connect").click();
    await expectConnection(p.name);
    assert.match(await active.innerText(), /strata_test/);
    await runSql("select count(*) as event_count from events");
    await page.locator("tbody").getByText("200", { exact: true }).waitFor();
  }
  await runSql("use information_schema");
  await btn("Run SQL").click();
  await active.getByText("information_schema").waitFor();
  await runSql("select database() as current_db");
  await btn("Run SQL").click();
  await page.locator("tbody").getByText("information_schema").waitFor();
  await choose("Warehouse");
  await runSql("set search_path to public");
  await btn("Run SQL").click();
  await active.getByText(/search_path = public/).waitFor();
  await runSql("select 771 from pg_sleep(2)");
  await btn("Run SQL").click();
  await btn("Cancel query").waitFor();
  const busyTab = page.locator(".strip .current button:first-child");
  await busyTab.press("Shift+ArrowLeft");
  await page.locator(".strip > div:first-child.current").waitFor();
  assert.equal(await page.locator(".strip .current .icon").isDisabled(), true);
  await busyTab.click({ button: "right" });
  assert.equal(await btn("Close tab").isDisabled(), true);
  await btn("Close all tabs").click();
  assert.doesNotMatch(
    await dialog.locator(".closing-list").innerText(),
    /Warehouse/,
  );
  await btn("Cancel").click();
  await choose("Store operations");
  await page.locator("tbody").getByText("information_schema").waitFor();
  await btn("Query history").first().click();
  const row = dialog.locator(".history-item").filter({ hasText: "pg_sleep" });
  await row.click();
  await dialog
    .locator(".history-name")
    .filter({ hasText: "Warehouse" })
    .waitFor();
  await dialog
    .getByText("Completed", { exact: false })
    .filter({ visible: true })
    .last()
    .waitFor({ timeout: 8000 });
  await dialog
    .locator(".history-stats")
    .filter({ hasText: "Completed" })
    .waitFor({ timeout: 8000 });
  await snap("history-servers");
  const before = operations.length;
  await btn("Go to tab").click();
  await expectConnection("Warehouse");
  assert.match(
    await page.locator(".source.working").first().innerText(),
    /Warehouse/,
  );
  await page.locator("tbody").getByText("771").waitFor();
  assert.equal(await page.locator(".sources .source").count(), 3);
  await snap("server-switcher");
  await btn("Go back").click();
  await expectConnection("Store operations");
  assert.match(await active.innerText(), /information_schema/);
  assert.deepEqual(
    operations.slice(before).filter(([op]) => op === "query"),
    [],
  );
  // The schema switcher changes the whole session from the sidebar.
  await btn("Switch database").click();
  await dialog.getByRole("listitem").filter({ hasText: "strata_test" }).click();
  await active.getByText("strata_test").waitFor();
  await page.locator('aside [title^="events · "]').waitFor();
  await choose("Warehouse");
  await runSql("create schema reports; create table reports.daily (id int)");
  await btn("Run SQL").click();
  await btn("Switch schema").click();
  await dialog.getByText(/goes first in search_path/).waitFor();
  await snap("schema-picker");
  await btn("Close").last().click();
  await btn("Switch theme").click();
  await btn("Switch schema").click();
  await dialog.getByText(/goes first in search_path/).waitFor();
  await snap("schema-picker-dark");
  await btn("Close").last().click();
  await btn("Switch theme").click();
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  // The sidebar collapses once the narrow layout applies.
  await btn("Show sidebar").click();
  await btn("Switch schema").click();
  await dialog.getByText(/goes first in search_path/).waitFor();
  await snap("schema-picker-mobile");
  await btn("Close").last().click();
  await page.setViewportSize(size);
  await btn("Switch schema").click();
  await dialog.getByRole("listitem").filter({ hasText: "reports" }).click();
  await active.getByText(/search_path = reports, public/).waitFor();
  await page.locator('aside [title^="daily · "]').waitFor();
  await snap("schema-switched");
  await btn("Switch schema").click();
  assert.equal(
    await dialog.locator('[aria-current="true"]').innerText(),
    "reports",
  );
  await dialog.getByRole("listitem").filter({ hasText: "public" }).click();
  await page.locator('aside [title^="events · "]').waitFor();
  console.log(
    "Concurrent server history, MySQL USE, PostgreSQL search_path and schema switching passed",
  );
};
