import React, { useState } from "react";
import { ChevronRight, Folder } from "lucide-react";
import { groupProfiles } from "./projects.mjs";
import { save, saved } from "./ipc";

// Connections in All connections, grouped under their projects. A heading
// is a drop target for dragged connections and collapses its group; the
// collapsed groups are remembered.
export function ConnectionGroups({ projects, profiles, drag, row }) {
  const [closed, setClosed] = useState(() => saved("closedProjects", []));
  function toggle(name) {
    const next = closed.includes(name)
      ? closed.filter((n) => n !== name)
      : [...closed, name];
    setClosed(next);
    save("closedProjects", next);
  }
  const over = drag?.target?.key;
  return groupProfiles(projects, profiles).map(
    ({ project, profiles: rows }) => {
      const label = project || "No project";
      const open = !closed.includes(label);
      const target = over === "project:" + project;
      return (
        <section
          key={label}
          className="project-group"
          aria-label={label}
          data-project={project}
        >
          <button
            className={"project-heading" + (target ? " drop-target" : "")}
            aria-expanded={open}
            data-drop-project={project}
            onClick={() => toggle(label)}
          >
            <ChevronRight size={13} className={open ? "down" : ""} />
            <Folder size={14} />
            <span>{label}</span>
            <small>{rows.length}</small>
          </button>
          {open &&
            (rows.length ? (
              rows.map(row)
            ) : (
              <p
                className={"group-empty" + (target ? " drop-target" : "")}
                data-drop-project={project}
              >
                {drag ? "Drop here" : "Drag a connection here"}
              </p>
            ))}
        </section>
      );
    },
  );
}
