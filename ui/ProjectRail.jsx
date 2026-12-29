import React, { memo, useRef, useState } from "react";
import {
  ImageOff,
  ImagePlus,
  Layers,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { ContextMenu, menuPosition } from "./ContextMenu";
import { imageTypes } from "./projectImage";
import { useRailDrag } from "./railDrag";
import { projectImage, projectInitials, projectIsLive } from "./projects.mjs";

// Arrow keys move between rail buttons, like a toolbar.
function moveFocus(e) {
  if (e.shiftKey || !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key))
    return;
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

function Tile({
  name,
  image,
  live,
  selected,
  select,
  rename,
  remove,
  setImage,
  removeImage,
  over,
  drag,
  nudge,
}) {
  const picker = useRef(null);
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
        data-project={name}
        aria-keyshortcuts="Shift+ArrowUp Shift+ArrowDown"
        aria-pressed={selected}
        aria-label={name}
        aria-description={live ? "Has an open connection" : undefined}
        title={name}
        onPointerDown={(e) => drag.start(e, name)}
        onKeyDown={(e) => {
          if (!e.shiftKey || !["ArrowUp", "ArrowDown"].includes(e.key)) return;
          e.preventDefault();
          nudge(name, e.key === "ArrowUp" ? -1 : 1);
        }}
        onClick={(e) => !drag.dragged(e) && select(name)}
        onContextMenu={(e) => setMenu(menuPosition(e))}
      >
        {image ? (
          <img src={image} alt="" draggable={false} />
        ) : (
          <span aria-hidden="true">{projectInitials(name)}</span>
        )}
        {live && <i className="dot" aria-hidden="true" />}
      </button>
      <input
        ref={picker}
        type="file"
        hidden
        accept={imageTypes}
        aria-label={"Image for " + name}
        onChange={(e) => {
          const file = e.target.files[0];
          e.target.value = "";
          if (file) setImage(name, file);
        }}
      />
      {menu && (
        <ContextMenu target={menu} name={name} close={() => setMenu(null)}>
          <small>{name}</small>
          <button onClick={act(rename)}>
            <Pencil />
            Rename project
          </button>
          <button onClick={act(() => picker.current.click())}>
            <ImagePlus />
            {image ? "Change image…" : "Add image…"}
          </button>
          {image && (
            <button onClick={act(removeImage)}>
              <ImageOff />
              Remove image
            </button>
          )}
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
  images,
  profiles,
  selected,
  select,
  create,
  rename,
  remove,
  setImage,
  removeImage,
  reorder,
  drag,
}) {
  const over = drag?.target?.key;
  const tiles = useRailDrag(reorder);
  // One place up or down. Focus stays on the tile, as React only moves it.
  function nudge(name, by) {
    const from = projects.indexOf(name);
    const to = from + by;
    if (to < 0 || to >= projects.length) return;
    reorder(name, projects[by < 0 ? to : to + 1] ?? "");
  }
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
          image={projectImage(images, name)}
          live={projectIsLive(profiles, name)}
          selected={selected === name}
          over={over === "project:" + name}
          drag={tiles}
          nudge={nudge}
          {...{ select, rename, remove, setImage, removeImage }}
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
