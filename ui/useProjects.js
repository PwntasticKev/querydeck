import { useState } from "react";
import { save, saved } from "./ipc";
import { readProjectImage } from "./projectImage";
import {
  addProject,
  cleanImages,
  cleanProject,
  moveProfile,
  moveProject,
  organizeProfile,
  projectList,
  removeProject,
  renameImage,
  renameProject,
  withImage,
} from "./projects.mjs";

// Project list, the project picked in the sidebar rail, and the actions that
// change them. `update` stores a new profile list. Every action throws a
// user-facing error instead of saving a bad state.
export function useProjects(profiles, update) {
  const [names, setNames] = useState(() => saved("projects", []));
  const [picked, setPicked] = useState(() => saved("project", ""));
  const [images, setImages] = useState(() =>
    cleanImages(saved("projectImages", {})),
  );
  const projects = projectList(names, profiles);
  const selected = projects.includes(picked) ? picked : "";
  function store(next) {
    setNames(next);
    save("projects", next);
  }
  // Reads the stored copy, as an image may finish loading after other changes.
  function storeImages(change) {
    const next = change(cleanImages(saved("projectImages", {})));
    const kept = save("projectImages", next);
    if (kept) setImages(next);
    return kept;
  }
  function select(name) {
    setPicked(name);
    save("project", name);
  }
  return {
    projects,
    images,
    selected,
    select,
    // `move` is a connection dropped on the new-project tile.
    create(name, move) {
      const next = addProject(projects, name);
      if (move) update(moveProfile(profiles, move, { project: next.at(-1) }));
      store(next);
      select(next.at(-1));
    },
    // A dragged connection. Its target project already exists in the rail.
    move(id, { project, before }) {
      update(moveProfile(profiles, id, { project, before }));
    },
    // A tile dragged in the rail. Groups in the list follow the same order.
    reorder(name, before) {
      store(moveProject(projects, name, before));
    },
    rename(from, name) {
      const next = renameProject(projects, profiles, from, name);
      store(next.names);
      update(next.profiles);
      storeImages((all) => renameImage(all, from, cleanProject(name)));
      if (selected === from) select(cleanProject(name));
    },
    remove(name) {
      const next = removeProject(projects, profiles, name);
      store(next.names);
      update(next.profiles);
      storeImages((all) => withImage(all, name, ""));
      if (selected === name) select("");
    },
    async setImage(name, file) {
      const url = await readProjectImage(file);
      if (!storeImages((all) => withImage(all, name, url)))
        throw new Error("This image could not be saved.");
    },
    removeImage(name) {
      storeImages((all) => withImage(all, name, ""));
    },
    organize(id, fields) {
      const project = cleanProject(fields.project);
      const known = !project || projects.includes(project);
      const next = known ? projects : addProject(projects, project);
      update(organizeProfile(profiles, id, fields));
      if (!known) store(next);
    },
  };
}
