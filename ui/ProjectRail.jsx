import React, { memo, useState } from "react";
import { Layers, Pencil, Plus, Trash2 } from "lucide-react";
import { ContextMenu, menuPosition } from "./ContextMenu";
import { projectInitials, projectIsLive } from "./projects.mjs";

// Arrow keys move between rail buttons, like a toolbar.
function moveFocus(e) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
  e.preventDefault();
  const items = Array.from(e.currentTarget.querySelectorAll("button"));
  const i = items.indexOf(document.activeElement);
  const last = items.length - 1;
  const next =
    e.key === "Home"
      ? 0
      : e.key === "End"
        ? last
        : Math.min(last, Math.max(0, i + (e.key === "ArrowDown" ? 1 : -1)));
  items[next]?.focus();
}

function Tile({ name, live, selected, select, rename, remove, over }) {
  const [menu, setMenu] = useState(null);
  const act = (fn) => () => {
    setMenu(null);
    fn(name);
  };
  return (
    <>
      <button
        className={"rail-tile" + (over ? " drop-target" : "")}
        data-drop-project={name}
        aria-pressed={selected}
        aria-label={name}
        aria-description={live ? "Has an open connection" : undefined}
        title={name}
        onClick={() => select(name)}
        onContextMenu={(e) => setMenu(menuPosition(e))}
      >
        <span aria-hidden="true">{projectInitials(name)}</span>
        {live && <i className="dot" aria-hidden="true" />}
      </button>
      {menu && (
        <ContextMenu target={menu} name={name} close={() => setMenu(null)}>
          <small>{name}</small>
          <button onClick={act(rename)}>
            <Pencil />
            Rename project
          </button>
          <button onClick={act(remove)}>
            <Trash2 />
            Remove project
          </button>
        </ContextMenu>
      )}
    </>
  );
}

export const ProjectRail = memo(function ProjectRail({
  projects,
  profiles,
  selected,
  select,
  create,
  rename,
  remove,
  drag,
}) {
  const over = drag?.target?.key;
  return (
    <div
      className="project-rail"
      role="toolbar"
      aria-label="Projects"
      aria-orientation="vertical"
      onKeyDown={moveFocus}
    >
      <button
        className="rail-tile all"
        aria-pressed={!selected}
        aria-label="All connections"
        title="All connections"
        onClick={() => select("")}
      >
        <Layers size={16} />
      </button>
      {projects.map((name) => (
        <Tile
          key={name}
          name={name}
          live={projectIsLive(profiles, name)}
          selected={selected === name}
          over={over === "project:" + name}
          {...{ select, rename, remove }}
        />
      ))}
      <button
        className={"rail-tile add" + (over === "new" ? " drop-target" : "")}
        data-drop-new
        aria-label="New project"
        title={drag ? "Drop to start a new project" : "New project"}
        onClick={() => create()}
      >
        <Plus size={15} />
      </button>
    </div>
  );
});
