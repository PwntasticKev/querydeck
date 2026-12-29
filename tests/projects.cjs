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

test("dragging moves a connection into a project at the drop position", async () => {
  const { moveProfile, moveProject } = await load();
  const names = ["A", "B", "C"];
  assert.deepEqual(moveProject(names, "C", "A"), ["C", "A", "B"]);
  assert.deepEqual(moveProject(names, "A"), ["B", "C", "A"]);
  assert.deepEqual(moveProject(names, "A", "C"), ["B", "A", "C"]);
  assert.deepEqual(moveProject(names, "B", "B"), names);
  assert.throws(() => moveProject(names, "D"), /no longer exists/);
  const ids = (l) => l.map((p) => p.id);
  // Onto a project: after that project's last connection.
  const joined = moveProfile(list, "db-3", { project: "Fleetworks" });
  assert.deepEqual(ids(joined), ["db-1", "db-2", "db-3", "sample"]);
  assert.equal(joined[2].project, "Fleetworks");
  // Between rows: before the named connection, taking its project.
  const first = moveProfile(list, "db-3", {
    project: "Fleetworks",
    before: "db-1",
  });
  assert.deepEqual(ids(first), ["db-3", "db-1", "db-2", "sample"]);
  // Out of a project: the field is removed, not left empty.
  const out = moveProfile(list, "db-2", { project: "" });
  assert.equal("project" in out.find((p) => p.id === "db-2"), false);
  // The live session and the environment travel with it.
  const kept = moveProfile(list, "db-2", { project: "Other" });
  const moved = kept.find((p) => p.id === "db-2");
  assert.deepEqual(moved.tables, live.tables);
  assert.equal(moved.revision, 4);
  assert.equal(
    moveProfile(list, "db-1", { project: "Other" }).at(-1).environment,
    "production",
  );
  // A new project with no members yet goes to the end.
  assert.equal(
    moveProfile(list, "db-1", { project: "Other" }).at(-1).id,
    "db-1",
  );
  // Inputs stay untouched.
  assert.equal(list[2].project, undefined);
  assert.throws(() => moveProfile(list, "sample", { project: "X" }), /sample/);
  assert.throws(
    () => moveProfile(list, "gone", { project: "X" }),
    /no longer saved/,
  );
});

test("connections are grouped by project with the rest last", async () => {
  const { groupProfiles } = await load();
  const groups = groupProfiles(["Fleetworks", "Empty"], list);
  assert.deepEqual(
    groups.map((g) => [g.project, g.profiles.map((p) => p.id)]),
    [
      ["Fleetworks", ["db-1", "db-2"]],
      ["Empty", []],
      ["", ["db-3", "sample"]],
    ],
  );
});

test("project images follow renames, clear, and ignore damaged storage", async () => {
  const { cleanImages, projectImage, renameImage, withImage } = await load();
  const url = "data:image/png;base64,AAAA";
  assert.deepEqual(cleanImages(null), {});
  assert.deepEqual(cleanImages({ A: url, B: "https://x.test/a.png", C: 1 }), {
    A: url,
  });
  const images = withImage({}, "Fleetworks", url);
  assert.equal(projectImage(images, "Fleetworks"), url);
  assert.equal(projectImage(images, "constructor"), "");
  assert.deepEqual(renameImage(images, "Fleetworks", "Fleet"), { Fleet: url });
  assert.deepEqual(renameImage(images, "Fleetworks", "Fleetworks"), images);
  assert.equal(renameImage(images, "Other", "X"), images);
  assert.deepEqual(withImage(images, "Fleetworks", ""), {});
});

test("project images fit whole inside the square tile", async () => {
  const { fitSquare } = await load();
  assert.deepEqual(fitSquare(192, 96, 96), {
    x: 0,
    y: 24,
    width: 96,
    height: 48,
  });
  assert.deepEqual(fitSquare(0, 0, 96), { x: 0, y: 0, width: 96, height: 96 });
});

test("a bubble says the environment, or the name when that is unclear", async () => {
  const { bubbleLabels } = await load();
  const labels = (...items) => [
    ...bubbleLabels(
      items.map(([name, environment], id) => ({ id, name, environment })),
    ).values(),
  ];
  assert.deepEqual(
    labels(["A", "production"], ["B", "development"], ["C", "local"], ["D"]),
    ["Prod", "Dev", "Local", "D"],
  );
  assert.deepEqual(
    labels(["East", "production"], ["West", "production"], ["QA", "staging"]),
    ["East", "West", "Staging"],
  );
});

test("picking a project shows its last used open connection, never production first", async () => {
  const { projectConnection } = await load();
  const at = (id, environment, tables = []) => ({
    id,
    environment,
    tables,
    project: "Orders",
  });
  const all = [
    at("prod", "production"),
    at("dev", "development"),
    at("off", "local", null),
  ];
  const pick = (list, recent) => projectConnection(list, "Orders", recent)?.id;
  assert.equal(pick(all, []), "dev");
  assert.equal(pick(all, ["other", "prod", "dev"]), "prod");
  assert.equal(pick(all, ["off", "dev"]), "dev");
  assert.equal(pick([all[0]], []), "prod");
  assert.equal(pick([all[2]], ["off"]), undefined);
  assert.equal(projectConnection(all, "Else", []), undefined);
});
