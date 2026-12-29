// Pure helpers for grouping saved connections into projects and labelling
// them with an environment. Projects are names: a profile belongs to the
// project it names, and the saved project list keeps their order and lets a
// project exist before any connection is moved into it.
// Every helper returns new arrays and objects, and live session fields on a
// profile (tables, scope, revision) are always carried over untouched.

export const MAX_PROJECT_NAME = 48;

export const environments = Object.freeze([
  Object.freeze({ id: "local", label: "Local" }),
  Object.freeze({ id: "development", label: "Development" }),
  Object.freeze({ id: "staging", label: "Staging" }),
  Object.freeze({ id: "production", label: "Production" }),
]);

const shortLabels = Object.freeze({
  local: "Local",
  development: "Dev",
  staging: "Staging",
  production: "Prod",
});

export const shortEnvironment = (id) => shortLabels[id] ?? "";

// What each bubble of one project says: its environment, or its own name
// when it has none or shares it with another connection.
export function bubbleLabels(profiles) {
  const alone = (env) =>
    env && profiles.filter((p) => p.environment === env).length === 1;
  return new Map(
    profiles.map((p) => [
      p.id,
      (alone(p.environment) && shortEnvironment(p.environment)) || p.name,
    ]),
  );
}

// The connection to show when a project is picked: the one used last, else
// one that is not production. `recent` is connection ids, latest first. Only
// open connections count, so picking a project never asks for a password.
export function projectConnection(profiles, name, recent) {
  const open = profiles.filter((p) => p.project === name && p.tables);
  const last = recent.find((id) => open.some((p) => p.id === id));
  return (
    open.find((p) => p.id === last) ??
    open.find((p) => p.environment !== "production") ??
    open[0]
  );
}

export function cleanProject(value) {
  if (typeof value !== "string") return "";
  return value.trim().replace(/\s+/g, " ").slice(0, MAX_PROJECT_NAME).trim();
}

export function cleanEnvironment(value) {
  return environments.some((env) => env.id === value) ? value : "";
}

export const environmentLabel = (id) =>
  environments.find((env) => env.id === id)?.label ?? "";

// Only the stored keys, and only when set, so profiles without a project
// round-trip exactly as they did before projects existed.
export function projectFields(record) {
  const project = cleanProject(record?.project);
  const environment = cleanEnvironment(record?.environment);
  return {
    ...(project ? { project } : {}),
    ...(environment ? { environment } : {}),
  };
}

const sameName = (a, b) => a.toLocaleLowerCase() === b.toLocaleLowerCase();

// The saved order first, then any project a profile names that the saved
// list is missing (for example from an older copy of the list).
export function projectList(savedNames, profiles) {
  const names = [];
  const add = (value) => {
    const name = cleanProject(value);
    if (name && !names.some((n) => sameName(n, name))) names.push(name);
  };
  if (Array.isArray(savedNames)) savedNames.forEach(add);
  const extra = (profiles ?? [])
    .map((p) => cleanProject(p?.project))
    .filter((name) => name && !names.some((n) => sameName(n, name)))
    .sort((a, b) => a.localeCompare(b));
  extra.forEach(add);
  return names;
}

function freshName(names, value, except = "") {
  const name = cleanProject(value);
  if (!name) throw new Error("Enter a project name.");
  if (names.some((n) => n !== except && sameName(n, name)))
    throw new Error("A project named " + name + " already exists.");
  return name;
}

export function addProject(names, value) {
  return [...names, freshName(names, value)];
}

export function renameProject(names, profiles, from, value) {
  if (!names.includes(from)) throw new Error("This project no longer exists.");
  const to = freshName(names, value, from);
  return {
    names: names.map((n) => (n === from ? to : n)),
    profiles: profiles.map((p) =>
      p.project === from ? { ...p, project: to } : p,
    ),
  };
}

// Puts a project just before another one, or last when `before` is empty.
export function moveProject(names, name, before = "") {
  if (!names.includes(name)) throw new Error("This project no longer exists.");
  if (name === before) return names;
  const others = names.filter((n) => n !== name);
  const target = others.indexOf(before);
  const at = target < 0 ? others.length : target;
  return [...others.slice(0, at), name, ...others.slice(at)];
}

// Removing a project keeps its connections; they just lose the project.
export function removeProject(names, profiles, name) {
  return {
    names: names.filter((n) => n !== name),
    profiles: profiles.map((p) => {
      if (p.project !== name) return p;
      const { project, ...rest } = p;
      return rest;
    }),
  };
}

// Project and environment are labels, so they can change while connected.
export function organizeProfile(list, id, { project, environment }) {
  if (id === "sample")
    throw new Error("The sample connection can’t be moved to a project.");
  if (!list.some((p) => p.id === id))
    throw new Error("This connection is no longer saved.");
  const fields = projectFields({ project, environment });
  return list.map((p) => {
    if (p.id !== id) return p;
    const { project: _p, environment: _e, ...rest } = p;
    return { ...rest, ...fields };
  });
}

// "" selects every connection.
export const inProject = (profile, selected) =>
  !selected || profile.project === selected;

export const projectIsLive = (profiles, name) =>
  profiles.some((p) => p.project === name && !!p.tables);

// Project images are small PNG data URLs keyed by project name. Anything
// else in storage is ignored.
export function cleanImages(value) {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      ([, url]) =>
        typeof url === "string" && url.startsWith("data:image/png;base64,"),
    ),
  );
}

export const projectImage = (images, name) =>
  Object.hasOwn(images, name) ? images[name] : "";

// An empty `url` removes the image.
export function withImage(images, name, url) {
  const { [name]: _old, ...rest } = images;
  return url ? { ...rest, [name]: url } : rest;
}

export function renameImage(images, from, to) {
  const url = projectImage(images, from);
  return url ? withImage(withImage(images, from, ""), to, url) : images;
}

// Where an image goes in a square of `size`: whole, centred and undistorted,
// so a wide logo is never cropped.
export function fitSquare(width, height, size) {
  // An SVG without its own size reports 0.
  const w = width || size;
  const h = height || size;
  const scale = size / Math.max(w, h);
  return {
    x: (size - w * scale) / 2,
    y: (size - h * scale) / 2,
    width: w * scale,
    height: h * scale,
  };
}

export function projectInitials(name) {
  const words = cleanProject(name).split(" ").filter(Boolean);
  if (!words.length) return "";
  return words
    .slice(0, 2)
    .map((w) => Array.from(w)[0])
    .join("")
    .toLocaleUpperCase();
}

// Dragging a connection: it joins `project` ("" for none) and lands just
// before the connection `before`, or after the project's last connection
// when `before` is empty. Its environment and live session are kept.
export function moveProfile(list, id, { project, before = "" }) {
  if (id === "sample")
    throw new Error("The sample connection can’t be moved to a project.");
  const moving = list.find((p) => p.id === id);
  if (!moving) throw new Error("This connection is no longer saved.");
  const name = cleanProject(project);
  const { project: _old, ...rest } = moving;
  const moved = name ? { ...rest, project: name } : rest;
  const others = list.filter((p) => p.id !== id);
  const target =
    before && before !== id ? others.findIndex((p) => p.id === before) : -1;
  const last = others.findLastIndex(
    (p) => p.id !== "sample" && cleanProject(p.project) === name,
  );
  const at = target >= 0 ? target : last >= 0 ? last + 1 : others.length;
  return [...others.slice(0, at), moved, ...others.slice(at)];
}

// Rows for the All connections list: one group per project in rail order,
// then connections without a project. Empty projects still get a group so
// connections can be dragged into them.
export function groupProfiles(projects, profiles) {
  const groups = projects.map((name) => ({
    project: name,
    profiles: profiles.filter((p) => p.project === name),
  }));
  const loose = profiles.filter((p) => !projects.includes(p.project));
  return [...groups, { project: "", profiles: loose }];
}
