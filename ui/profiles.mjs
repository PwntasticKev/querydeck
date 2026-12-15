// Pure helpers for saved connection profiles. Every result passes through
// the storage allowlist, so live sessions and credentials never leak into a
// copy or an edited profile.
import { storedProfiles } from "./engines.mjs";

const MAX_ATTEMPTS = 100;
const defaultId = () =>
  "db-" + crypto.getRandomValues(new Uint32Array(4)).join("-");

function stored(profile) {
  const [clean] = storedProfiles([profile]);
  if (!clean)
    throw new Error("This connection is not valid. Check its details.");
  return clean;
}

function savedIndex(list, id) {
  if (id === "sample")
    throw new Error("The sample connection can’t be changed.");
  const index = list.findIndex((p) => p.id === id);
  if (index < 0) throw new Error("This connection is no longer saved.");
  return index;
}

function freshId(list, makeId) {
  const taken = new Set(list.map((p) => p.id));
  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    const id = makeId();
    if (typeof id === "string" && id && !taken.has(id)) return id;
  }
  throw new Error("Could not create a unique connection id.");
}

function copyName(list, name) {
  const taken = new Set(list.map((p) => p.name));
  const base = name + " copy";
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(base + " " + n)) n++;
  return base + " " + n;
}

// Saved profiles can be edited only while disconnected, so an open session
// never runs against details that no longer match its profile.
export const canEdit = (profile) =>
  !!profile && profile.id !== "sample" && !profile.tables && !profile.retired;

export function duplicateProfile(list, profile, makeId = defaultId) {
  const index = savedIndex(list, profile?.id);
  const source = list[index];
  const copy = stored({
    ...source,
    id: freshId(list, makeId),
    name: copyName(list, source.name),
  });
  return [...list.slice(0, index + 1), copy, ...list.slice(index + 1)];
}

export function editProfile(list, edited) {
  const index = savedIndex(list, edited?.id);
  if (!canEdit(list[index]))
    throw new Error("Disconnect before editing this connection.");
  const clean = stored(edited);
  return list.map((p, i) => (i === index ? clean : p));
}
