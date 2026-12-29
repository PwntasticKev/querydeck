import { Avatar } from "./Settings";
import { Settings as Gear } from "lucide-react";
import { Preferences, shortcut, useHints } from "./Preferences";
import { ContextMenu, menuPosition } from "./ContextMenu";
import React, {
  memo,
  useDeferredValue,
  useState,
  useLayoutEffect,
  useRef,
} from "react";
import {
  ChevronRight,
  Pin,
  PanelLeft,
  Plus,
  Search,
  Table2,
  TableProperties,
  PanelsTopLeft,
  SquareTerminal,
  Database,
  Eye,
  Moon,
  Sun,
  RefreshCw,
  X,
  History,
  Info,
  Columns3,
  KeyRound,
  Unplug,
  Trash2,
  Pencil,
  Copy,
  ChevronsUpDown,
  FolderInput,
  LockKeyhole,
} from "lucide-react";
import { Icon, titleBarPress } from "./shared";
import { Mark, EngineLogo } from "./Brand";
import { RelationMenu } from "./RelationMenu";
import { address, locationFor } from "./navigation.mjs";
import { call, save, saved } from "./ipc";
import { SideDivider } from "./SideDivider";
import { filterRelations, relationKinds, matchParts } from "./schema.mjs";
import { canEdit } from "./profiles.mjs";
import { sqlName } from "./copyFormats.mjs";
import { SQL_NAME } from "./EditorMenu";
import { canSwitch, schemaWord } from "./schemaSwitch.mjs";
import { environmentLabel, inProject } from "./projects.mjs";
import { statusLabel } from "./keepConnected.mjs";
import { connectionLabel, writeLock } from "./safety.mjs";
import { ProjectRail } from "./ProjectRail";
import { ConnectionGroups } from "./ConnectionList";
import { useConnectionDrag } from "./connectionDrag";
import "./projectRail.css";
import "./connectionGroups.css";
import "./profiles.css";
// Reuse the static glyphs when the same relations survive a catalog refresh.
const tableIcon = <Table2 size={15} />;
const viewIcon = <Eye size={15} />;
const arrow = <ChevronRight size={13} />;
const expandedArrow = <ChevronRight className="down" size={13} />;

// Memoized so typing in the editor only re-renders the rows whose props
// actually changed. The filter re-renders the shown rows to mark matches.
// Callbacks from App are stable.
const Relation = memo(function Relation({
  name,
  kind,
  revision,
  db,
  active,
  pinned,
  context,
  open,
  error,
  engine,
  filter,
}) {
  const [expanded, set] = useState(null);
  // Drag a table or column into the SQL editor to type its name there.
  const dragName = (text) => (e) => {
    const name = sqlName(text, engine);
    e.dataTransfer.setData("text/plain", name);
    e.dataTransfer.setData(SQL_NAME, name);
    e.dataTransfer.effectAllowed = "copy";
  };
  const [field, setField] = useState(null);
  // Reuse the row DOM but never show fields from a previous schema.
  const fields =
    expanded && expanded.revision === revision ? expanded.rows : null;
  async function toggle() {
    if (fields) return set(null);
    try {
      const { data } = await call("columns", { table: name, db });
      set({ revision, rows: data.rows });
    } catch (e) {
      error(e.message);
    }
  }
  return (
    <>
      <div
        className={"relation " + (active ? "selected" : "")}
        onContextMenu={(e) => {
          context({ db, name, kind, ...menuPosition(e) });
        }}
      >
        <button
          aria-label={"Columns of " + name}
          aria-expanded={!!fields}
          onClick={toggle}
        >
          {fields ? expandedArrow : arrow}
        </button>
        <button
          onClick={() => open(db, name, kind)}
          title={name + " · Drag into the editor to insert its name"}
          draggable
          onDragStart={dragName(name)}
        >
          {kind === "table" ? tableIcon : viewIcon}
          <span>
            {filter
              ? matchParts(name, filter).map((part, i) =>
                  part.hit ? <mark key={i}>{part.text}</mark> : part.text,
                )
              : name}
          </span>
          {pinned && <Pin size={13} aria-label="Pinned" />}
        </button>
      </div>
      {fields?.map(([field, type, pk]) => (
        <div
          className="field"
          key={field}
          draggable
          onDragStart={dragName(field)}
          title={field + " · Drag into the editor to insert its name"}
          onContextMenu={(e) => setField({ field, type, ...menuPosition(e) })}
        >
          {pk === "1" ? <KeyRound size={13} /> : <Columns3 size={13} />}
          <span>{field}</span>
          <small>{type}</small>
        </div>
      ))}
      {field && (
        <ContextMenu
          target={field}
          name={field.field}
          className="cell-menu"
          close={() => setField(null)}
        >
          <small>
            {name}.{field.field}
          </small>
          {[
            ["Copy column name", field.field],
            ["Copy table.column", name + "." + field.field],
            ["Copy type", field.type],
          ].map(([label, text]) => (
            <button
              key={label}
              disabled={!text}
              onClick={() => {
                setField(null);
                navigator.clipboard
                  .writeText(text)
                  .catch(() =>
                    error("Could not copy. Clipboard access is unavailable."),
                  );
              }}
            >
              <Copy />
              {label}
            </button>
          ))}
        </ContextMenu>
      )}
    </>
  );
});
// Row classes, including where a dragged connection would land.
function sourceClass(id, current, drag) {
  const names = ["source"];
  if (current) names.push("working");
  if (drag?.id === id) names.push("dragged");
  if (drag?.target?.row === id)
    names.push(drag.target.after ? "drop-after" : "drop-before");
  return names.join(" ");
}
function Source({
  profile: p,
  current,
  connecting,
  choose,
  refresh,
  disconnect,
  remove,
  edit,
  duplicate,
  organize,
  open,
  dragging,
}) {
  const [menu, setMenu] = useState(null);
  const env = environmentLabel(p.environment);
  const found = p.tables;
  const pending = connecting.includes(p.id);
  const editing = ["Edit connection", Pencil, () => edit(p)];
  const quick = [
    found && ["Refresh schema", RefreshCw, () => refresh(p.id)],
    canEdit(p) && editing,
    p.id !== "sample" && ["Duplicate connection", Copy, () => duplicate(p)],
    p.id !== "sample" &&
      (found || p.retired) && ["Disconnect", Unplug, () => disconnect(p)],
  ].filter(Boolean);
  const removal = ["Remove connection", Trash2, () => remove(p)];
  // Organizing lives only in the menu; the hover row stays short.
  const organizing = p.id !== "sample" && [
    "Project and environment",
    FolderInput,
    () => organize(p),
  ];
  // Live rows keep removal and editing in the menu so the hover icons stay
  // clear of the name.
  const live = found || p.retired;
  const icons = live ? quick.filter((q) => q !== editing) : [...quick, removal];
  const act = (fn) => () => {
    setMenu(null);
    fn();
  };
  return (
    <div
      className={sourceClass(p.id, current, dragging?.drag)}
      data-id={p.id}
      data-project={p.project ?? ""}
    >
      <button
        onPointerDown={(e) => dragging?.start(e, p.id)}
        onClickCapture={dragging?.guard}
        onContextMenu={(e) => setMenu(menuPosition(e))}
        aria-haspopup="dialog"
        aria-current={current ? "true" : undefined}
        aria-label={p.name}
        title={[
          p.name,
          p.readOnly && "Read only",
          env,
          p.project,
          address(p),
          p.scope,
          p.trouble?.message,
        ]
          .filter(Boolean)
          .join(" · ")}
        aria-description={found ? "Resume workspace" : "Connect"}
        aria-busy={pending || undefined}
        onClick={() => choose(p)}
      >
        <EngineLogo name={p.provider ?? p.engine} size={19} />
        <span className={current ? "connection-text" : "profile-name"}>
          <span>{p.name}</span>
          <small>
            {p.readOnly && (
              <em className="env read-only">
                <LockKeyhole size={11} aria-hidden="true" />
                Read only
              </em>
            )}
            {p.readOnly && " · "}
            {env && <em className={"env env-" + p.environment}>{env}</em>}
            {env && " · "}
            {found ? locationFor(p) : statusLabel(p, pending)}
          </small>
        </span>
        <i className={found ? "dot" : "dot off"} />
      </button>
      <div className="profile-actions">
        {icons.map(([label, glyph, fn]) => (
          <Icon key={label} {...{ label, glyph }} onClick={fn} />
        ))}
      </div>
      {menu && (
        <ContextMenu target={menu} name={p.name} close={() => setMenu(null)}>
          <small>{p.name}</small>
          <button onClick={act(() => (found ? open(p.id) : choose(p)))}>
            <Plus />
            {found ? "New query" : "Reconnect"}
          </button>
          {[...quick, organizing, removal]
            .filter(Boolean)
            .map(([label, Glyph, fn]) => (
              <button
                key={label}
                className={label === removal[0] ? "danger" : undefined}
                onClick={act(fn)}
              >
                <Glyph />
                {label}
              </button>
            ))}
        </ContextMenu>
      )}
    </div>
  );
}
const Tree = memo(function Tree({
  profile: p,
  pins,
  activeTable,
  context,
  open,
  error,
  filter,
  clearFilter,
  switchSchema,
}) {
  const [hidden, hide] = useState({});
  const found = filterRelations(p.tables, filter);
  const items = found && found.count > 0 ? found : null;
  const empty = found && found.count === 0;
  const { keys } = React.useContext(Preferences);
  return (
    <div className="tree">
      {found && (
        <button
          className="newsql"
          title={"Open a new SQL tab on " + p.name}
          onClick={() => open(p.id)}
        >
          <SquareTerminal size={16} />
          New query
          {keys.openTab && <kbd>{shortcut(keys.openTab)}</kbd>}
        </button>
      )}
      {canSwitch(p) && (
        <button
          className="switch-schema"
          title={"Choose the " + schemaWord(p.engine) + " for this session"}
          onClick={() => switchSchema(p)}
        >
          <ChevronsUpDown size={13} />
          Switch {schemaWord(p.engine)}
        </button>
      )}
      {items &&
        relationKinds.map((kind) => {
          const rows = pins.size
            ? [
                ...items[kind].filter((row) => pins.has(row.name)),
                ...items[kind].filter((row) => !pins.has(row.name)),
              ]
            : items[kind];
          if (!rows.length) return null;
          const show = filter || !hidden[kind];
          return (
            <React.Fragment key={kind}>
              <button
                className="group"
                aria-expanded={!!show}
                onClick={() =>
                  hide((prev) => ({ ...prev, [kind]: !prev[kind] }))
                }
              >
                <ChevronRight size={13} className={show ? "down" : ""} />
                {kind === "table" ? (
                  <TableProperties size={16} />
                ) : (
                  <PanelsTopLeft size={16} />
                )}
                {kind === "table" ? "Tables" : "Views"}
                <small>{rows.length}</small>
              </button>
              {show &&
                rows.map(({ name }) => (
                  <Relation
                    key={name}
                    revision={p.revision}
                    name={name}
                    db={p.id}
                    engine={p.engine}
                    kind={kind}
                    pinned={pins.has(name)}
                    active={activeTable === name}
                    filter={filter}
                    context={context}
                    open={open}
                    error={error}
                  />
                ))}
            </React.Fragment>
          );
        })}
      {empty &&
        (filter ? (
          <div className="project-empty">
            <p>No tables or views match “{filter}”.</p>
            <button onClick={() => clearFilter("")}>
              <X size={14} />
              Clear search
            </button>
          </div>
        ) : (
          <div className="project-empty">
            <p>No tables or views in this {schemaWord(p.engine)} yet.</p>
            <button onClick={() => open(p.id)}>
              <SquareTerminal size={14} />
              New query
            </button>
          </div>
        ))}
    </div>
  );
});
export const Sidebar = memo(function Sidebar({
  profiles,
  theme,
  toggleTheme,
  settings,
  palette,
  collapse,
  add,
  history,
  updates,
  available,
  choose,
  projects,
  projectImages,
  project: selected,
  selectProject,
  newProject,
  renameProject,
  removeProject,
  setProjectImage,
  removeProjectImage,
  reorderProject,
  moveConnection,
  profile,
  activeDb,
  activeTable,
  ...rest
}) {
  const pinKey = JSON.stringify(["pins", profile.id, profile.scope]);
  const [cache, updatePins] = useState({});
  const pins = React.useMemo(() => {
    const list = cache[pinKey] ?? saved(pinKey, []);
    return new Set(Array.isArray(list) ? list : []);
  }, [cache, pinKey]);
  function togglePin() {
    const next = pins.has(menu.name)
      ? [...pins].filter((name) => name !== menu.name)
      : [...pins, menu.name];
    updatePins({ ...cache, [pinKey]: next });
    save(pinKey, next);
  }
  const hint = useHints();
  const [filter, set] = useState("");
  const [menu, context] = useState(null);
  const [search, searchFor] = useState(null);
  function searchKey(e) {
    if (e.key === "Escape" && filter) {
      e.preventDefault();
      set("");
      return;
    }
    if (e.nativeEvent.isComposing || !["ArrowDown", "Enter"].includes(e.key))
      return;
    e.preventDefault();
    if (!filter.trim()) return;
    // Resolve the actual input even before a deferred render commits.
    const result = filterRelations(profile.tables, filter);
    if (!result?.count) return;
    const rows = result.table.length ? result.table : result.view;
    const first = rows.find((row) => pins.has(row.name)) ?? rows[0];
    if (e.key === "Enter") rest.open(profile.id, first.name, first.kind);
    else if (filter === deferred)
      nav.current.querySelector(".relation button[title]")?.focus();
  }
  // The input stays urgent; the tree re-filters at lower priority so large
  // catalogs never block keystrokes.
  const deferred = useDeferredValue(filter);
  const nav = useRef(null);
  const sources = useRef(null);
  // Search looks through every project; otherwise show the picked one.
  const needle = search?.trim().toLowerCase() ?? "";
  const matches = profiles.filter((p) =>
    needle
      ? [
          p.name,
          address(p),
          locationFor(p),
          p.provider,
          p.engine,
          p.project,
          environmentLabel(p.environment),
        ].some((v) => v?.toLowerCase().includes(needle))
      : inProject(p, selected),
  );
  const hidden = !!profile.id && !matches.some((p) => p.id === activeDb);
  const dragging = useConnectionDrag((id, target) =>
    target.create ? newProject(id) : moveConnection(id, target),
  );
  // All connections shows project groups once there is a project to show.
  const grouped = !needle && !selected && projects.length > 0;
  const row = (p) => (
    <Source
      key={p.id}
      {...rest}
      profile={p}
      dragging={dragging}
      current={activeDb === p.id}
      choose={(p) => {
        searchFor(null);
        choose(p);
      }}
    />
  );
  useLayoutEffect(() => {
    sources.current
      .querySelector(".working")
      ?.scrollIntoView({ block: "nearest" });
    nav.current.scrollTop = 0;
  }, [activeDb]);
  useLayoutEffect(() => {
    nav.current
      .querySelector(".selected")
      ?.scrollIntoView({ block: "nearest" });
  }, [activeTable, activeDb]);
  return (
    <aside>
      <header onMouseDown={titleBarPress}>
        <Mark />
        QueryDeck
        <div className="spacer" />
        <Icon
          glyph={Search}
          label="Command palette"
          title={"Command palette" + hint("palette")}
          onClick={palette}
        />
        <Icon glyph={PanelLeft} label="Hide sidebar" onClick={collapse} />
      </header>
      <div className="sidebar-body">
        <ProjectRail
          projects={projects}
          images={projectImages}
          profiles={profiles}
          selected={selected}
          select={selectProject}
          create={newProject}
          rename={renameProject}
          remove={removeProject}
          setImage={setProjectImage}
          removeImage={removeProjectImage}
          reorder={reorderProject}
          drag={dragging.drag}
        />
        <div className="sidebar-main">
          <div className="sidebarTitle">
            <Database size={16} />
            <span className="sidebar-heading">{selected || "Connections"}</span>
            <div className="spacer" />
            {(profiles.length > 1 || search !== null) && (
              <Icon
                glyph={search === null ? Search : X}
                label={
                  search === null
                    ? "Search connections"
                    : "Close connection search"
                }
                onClick={() => searchFor(search === null ? "" : null)}
              />
            )}
            <Icon glyph={Plus} label="New connection" onClick={add} />
          </div>
          {search !== null && (
            <label className="search">
              <Search size={15} />
              <input
                autoFocus
                aria-label="Find connections"
                placeholder="Name, database or host…"
                value={search}
                onChange={(e) => searchFor(e.target.value)}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Escape") {
                    e.preventDefault();
                    searchFor(null);
                  }
                  if (e.key === "Enter" && matches.length === 1) {
                    e.preventDefault();
                    searchFor(null);
                    choose(matches[0]);
                  }
                }}
              />
            </label>
          )}
          <div
            className={"sources" + (dragging.drag ? " dragging" : "")}
            ref={sources}
          >
            {grouped ? (
              <ConnectionGroups
                projects={projects}
                profiles={matches}
                drag={dragging.drag}
                row={row}
              />
            ) : (
              matches.map(row)
            )}
            {!matches.length &&
              !grouped &&
              (needle || !selected ? (
                <div className="project-empty">
                  <p>
                    {profiles.length
                      ? "No connections match “" + search.trim() + "”."
                      : "No connections yet."}
                  </p>
                  {profiles.length ? (
                    <button onClick={() => searchFor(null)}>
                      <X size={14} />
                      Clear search
                    </button>
                  ) : (
                    <button onClick={add}>
                      <Plus size={15} />
                      New connection
                    </button>
                  )}
                </div>
              ) : (
                <div className="project-empty">
                  <p>
                    No connections in {selected} yet. Drag one onto its tile in
                    the rail, or right-click a connection and choose Project and
                    environment.
                  </p>
                  <button onClick={add}>
                    <Plus size={15} />
                    New connection
                  </button>
                </div>
              ))}
          </div>
          {(search !== null || hidden) && (
            <div className="search-scope">Browsing {profile.name}</div>
          )}
          <label className="search">
            <Search size={15} />
            <input
              aria-label="Find tables"
              placeholder="Find tables…"
              title={"Find tables" + hint("findTable")}
              onKeyDown={searchKey}
              value={filter}
              onChange={(e) => set(e.target.value)}
            />
            {filter && <Icon glyph={X} label="Clear" onClick={() => set("")} />}
          </label>
          <nav
            ref={nav}
            onKeyDown={(e) => {
              if (
                !["ArrowDown", "ArrowUp"].includes(e.key) ||
                !e.target.matches(".relation button[title]")
              )
                return;
              e.preventDefault();
              const buttons = Array.from(
                nav.current.querySelectorAll(".relation button[title]"),
              );
              const i =
                buttons.indexOf(e.target) + (e.key === "ArrowDown" ? 1 : -1);
              if (i < 0)
                nav.current.previousElementSibling
                  .querySelector("input")
                  .focus();
              else buttons[i]?.focus();
            }}
          >
            <Tree
              key={profile.id}
              pins={pins}
              profile={profile}
              context={context}
              open={rest.open}
              error={rest.error}
              switchSchema={rest.switchSchema}
              activeTable={activeTable}
              filter={deferred}
              clearFilter={set}
            />
          </nav>
          {menu && (
            <RelationMenu
              target={menu}
              engine={profile.engine}
              connection={connectionLabel(profile)}
              startExport={rest.startExport}
              lock={writeLock(profile)}
              pinned={pins.has(menu.name)}
              pin={togglePin}
              close={() => context(null)}
              open={rest.open}
            />
          )}
          {available && (
            <button className="available" onClick={updates}>
              Update to {available}
            </button>
          )}
        </div>
      </div>
      <footer>
        <button
          className="profile-button"
          aria-label="Your profile"
          onClick={() => settings("Your profile")}
        >
          <Avatar />
        </button>
        <button onClick={history} title={"Query history" + hint("history")}>
          <History size={16} />
          Query history
        </button>
        <div className="spacer" />
        <Icon
          glyph={Gear}
          label="Settings"
          title={"Settings" + hint("settings")}
          onClick={() => settings()}
        />
        <Icon label="About and updates" glyph={Info} onClick={updates} />
        <Icon
          glyph={theme === "dark" ? Sun : Moon}
          label="Switch theme"
          onClick={toggleTheme}
        />
      </footer>
      <SideDivider side="sidebar" close={collapse} />
    </aside>
  );
});
