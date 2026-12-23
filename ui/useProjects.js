import { useState } from "react";
import { save, saved } from "./ipc";
import {
  addProject,
  cleanProject,
  moveProfile,
  organizeProfile,
  projectList,
  removeProject,
  renameProject,
} from "./projects.mjs";

// Project list, the project picked in the sidebar rail, and the actions that
// change them. `update` stores a new profile list. Every action throws a
// user-facing error instead of saving a bad state.
export function useProjects(profiles, update) {
  const [names, setNames] = useState(() => saved("projects", []));
  const [picked, setPicked] = useState(() => saved("project", ""));
  const projects = projectList(names, profiles);
  const selected = projects.includes(picked) ? picked : "";
  function store(next) {
    setNames(next);
    save("projects", next);
  }
  function select(name) {
    setPicked(name);
    save("project", name);
  }
  return {
    projects,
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
    rename(from, name) {
      const next = renameProject(projects, profiles, from, name);
      store(next.names);
      update(next.profiles);
      if (selected === from) select(cleanProject(name));
    },
    remove(name) {
      const next = removeProject(projects, profiles, name);
      store(next.names);
      update(next.profiles);
      if (selected === name) select("");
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
