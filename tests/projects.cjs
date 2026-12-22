const { test } = require("node:test");
const assert = require("node:assert/strict");
const load = () => import("../ui/projects.mjs");

const prod = Object.freeze({
  id: "db-1",
  name: "Prod",
  engine: "MySQL",
  project: "Fleetworks",
  environment: "production",
});
const live = Object.freeze({
  id: "db-2",
  name: "Staging",
  engine: "MySQL",
  project: "Fleetworks",
  tables: [["orders", "table"]],
  revision: 4,
});
const loose = Object.freeze({ id: "db-3", name: "Scratch", engine: "SQLite" });
const sample = Object.freeze({ id: "sample", name: "Storefront" });
const list = Object.freeze([prod, live, loose, sample]);

test("stored fields keep only a clean project and a known environment", async () => {
  const { projectFields } = await load();
  assert.deepEqual(projectFields({}), {});
  assert.deepEqual(projectFields({ project: "  ", environment: "qa" }), {});
  assert.deepEqual(
    projectFields({ project: "  Fleet   works ", environment: "staging" }),
    { project: "Fleet works", environment: "staging" },
  );
  assert.equal(projectFields({ project: "x".repeat(90) }).project.length, 48);
  assert.deepEqual(projectFields({ project: 42, environment: null }), {});
});

test("project list keeps saved order and adds names only profiles mention", async () => {
  const { projectList } = await load();
  const profiles = [{ project: "Zeta" }, { project: "alpha" }, prod];
  assert.deepEqual(projectList(["Fleetworks", "Beta", "beta", ""], profiles), [
    "Fleetworks",
    "Beta",
    "alpha",
    "Zeta",
  ]);
  assert.deepEqual(projectList("damaged", []), []);
});

test("adding and renaming reject empty and duplicate names", async () => {
  const { addProject, renameProject } = await load();
  const names = ["Fleetworks"];
  assert.deepEqual(addProject(names, " Storefront "), [
    "Fleetworks",
    "Storefront",
  ]);
  assert.deepEqual(names, ["Fleetworks"]);
  assert.throws(() => addProject(names, "fleetworks"), /already exists/);
  assert.throws(() => addProject(names, "   "), /Enter a project name/);
  assert.throws(
    () => renameProject(names, list, "Missing", "X"),
    /no longer exists/,
  );
  // Renaming to a different case of the same name is allowed.
  assert.deepEqual(renameProject(names, [], "Fleetworks", "FleetWorks").names, [
    "FleetWorks",
  ]);
});

test("rename moves connections and keeps live sessions", async () => {
  const { renameProject } = await load();
  const next = renameProject(["Fleetworks"], list, "Fleetworks", "Fleet");
  assert.deepEqual(next.names, ["Fleet"]);
  assert.equal(next.profiles[0].project, "Fleet");
  assert.equal(next.profiles[1].project, "Fleet");
  assert.equal(next.profiles[1].tables, live.tables);
  assert.equal(next.profiles[2], loose);
  assert.equal(prod.project, "Fleetworks");
});

test("removing a project keeps its connections", async () => {
  const { removeProject } = await load();
  const next = removeProject(["Fleetworks", "Other"], list, "Fleetworks");
  assert.deepEqual(next.names, ["Other"]);
  assert.equal(next.profiles.length, list.length);
  assert.equal("project" in next.profiles[0], false);
  assert.equal(next.profiles[0].environment, "production");
  assert.equal(next.profiles[1].revision, 4);
});

test("organize labels a connected profile without dropping its session", async () => {
  const { organizeProfile } = await load();
  const next = organizeProfile(list, "db-2", {
    project: "Storefront",
    environment: "staging",
  });
  assert.equal(next[1].project, "Storefront");
  assert.equal(next[1].environment, "staging");
  assert.equal(next[1].tables, live.tables);
  assert.equal(next[0], prod);
  const cleared = organizeProfile(list, "db-1", {
    project: "",
    environment: "",
  });
  assert.equal("project" in cleared[0], false);
  assert.equal("environment" in cleared[0], false);
  assert.throws(() => organizeProfile(list, "sample", {}), /sample/);
  assert.throws(() => organizeProfile(list, "gone", {}), /no longer saved/);
});

test("filtering, live dots, labels and initials", async () => {
  const { inProject, projectIsLive, environmentLabel, projectInitials } =
    await load();
  assert.deepEqual(
    list.filter((p) => inProject(p, "Fleetworks")).map((p) => p.id),
    ["db-1", "db-2"],
  );
  assert.equal(list.filter((p) => inProject(p, "")).length, list.length);
  assert.equal(projectIsLive(list, "Fleetworks"), true);
  assert.equal(projectIsLive([prod], "Fleetworks"), false);
  assert.equal(environmentLabel("production"), "Production");
  assert.equal(environmentLabel("bogus"), "");
  assert.equal(projectInitials("fleetworks"), "F");
  assert.equal(projectInitials("client audit 2026"), "CA");
  assert.equal(projectInitials(""), "");
});
