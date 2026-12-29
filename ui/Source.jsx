import React, { useState } from "react";
import {
  Copy,
  Ellipsis,
  FolderInput,
  LockKeyhole,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Unplug,
} from "lucide-react";
import { Icon } from "./shared";
import { EngineLogo } from "./Brand";
import { ContextMenu, menuBelow, menuPosition } from "./ContextMenu";
import { address } from "./navigation.mjs";
import { canEdit } from "./profiles.mjs";
import { environmentLabel, shortEnvironment } from "./projects.mjs";
import { statusLabel } from "./keepConnected.mjs";

// Everything that can be done with one connection.
function ConnectionMenu({ target, close, profile: p, ...rest }) {
  const { choose, refresh, disconnect, remove, edit, duplicate, organize } =
    rest;
  const found = p.tables;
  const own = p.id !== "sample";
  const actions = [
    found && ["Refresh schema", RefreshCw, () => refresh(p.id)],
    canEdit(p) && ["Edit connection", Pencil, () => edit(p)],
    own && ["Duplicate connection", Copy, () => duplicate(p)],
    own && (found || p.retired) && ["Disconnect", Unplug, () => disconnect(p)],
    own && ["Project and environment", FolderInput, () => organize(p)],
    ["Remove connection", Trash2, () => remove(p)],
  ].filter(Boolean);
  const act = (fn) => () => {
    close();
    fn();
  };
  return (
    <ContextMenu target={target} name={p.name} close={close}>
      <small>{p.name}</small>
      <button onClick={act(() => (found ? rest.open(p.id) : choose(p)))}>
        <Plus />
        {found ? "New query" : "Reconnect"}
      </button>
      {actions.map(([label, Glyph, fn]) => (
        <button
          key={label}
          className={label === "Remove connection" ? "danger" : undefined}
          onClick={act(fn)}
        >
          <Glyph />
          {label}
        </button>
      ))}
    </ContextMenu>
  );
}

// The three dots that open the menu, on a row or beside the project name.
export function ConnectionActions({ profile, toggled, ...rest }) {
  const [menu, setMenu] = useState(null);
  const show = (target) => {
    setMenu(target);
    toggled?.(!!target);
  };
  return (
    <>
      <Icon
        glyph={Ellipsis}
        label="Connection actions"
        aria-haspopup="dialog"
        aria-description={profile.name}
        onClick={(e) => show(menuBelow(e))}
      />
      {menu && (
        <ConnectionMenu
          {...rest}
          target={menu}
          profile={profile}
          close={() => show(null)}
        />
      )}
    </>
  );
}

// Classes, including where a dragged connection would land.
function sourceClass({ id, current, drag, open, bubble }) {
  const names = ["source"];
  if (bubble) names.push("bubble");
  if (open) names.push("menu-open");
  if (current) names.push("working");
  if (drag?.id === id) names.push("dragged");
  if (drag?.target?.row === id)
    names.push(drag.target.after ? "drop-after" : "drop-before");
  return names.join(" ");
}

// Gold when only the user can fix it, such as a missing password.
function dotClass(p) {
  if (p.tables) return "dot";
  return ["password", "trust"].includes(p.trouble?.kind)
    ? "dot off asks"
    : "dot off";
}

function ReadOnly() {
  return <LockKeyhole size={11} role="img" aria-label="Read only" />;
}

// One connection: a line in a list, or a bubble showing only `bubble`, a
// short label, when a single project is open.
export function Source({ profile: p, current, connecting, bubble, ...rest }) {
  const { choose, dragging } = rest;
  const [menu, setMenu] = useState(null);
  const [open, setOpen] = useState(false);
  const pending = connecting.includes(p.id);
  const status = p.tables ? "" : statusLabel(p, pending);
  const env = "env env-" + p.environment;
  return (
    <div
      className={sourceClass({
        id: p.id,
        current,
        drag: dragging?.drag,
        open: menu || open,
        bubble,
      })}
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
          status,
          p.readOnly && "Read only",
          environmentLabel(p.environment),
          p.project,
          address(p),
          p.scope,
          p.trouble?.message,
        ]
          .filter(Boolean)
          .join(" · ")}
        aria-description={p.tables ? "Resume workspace" : status + ". Connect"}
        aria-busy={pending || undefined}
        onClick={() => choose(p)}
      >
        {bubble ? (
          <>
            <i className={dotClass(p)} />
            <span className={env}>{bubble}</span>
            {p.readOnly && <ReadOnly />}
          </>
        ) : (
          <>
            <EngineLogo name={p.provider ?? p.engine} size={16} />
            <span className="source-name">{p.name}</span>
            <small>
              {p.readOnly && <ReadOnly />}
              {status || (
                <span className={env}>{shortEnvironment(p.environment)}</span>
              )}
            </small>
            <i className={dotClass(p)} />
          </>
        )}
      </button>
      {!bubble && (
        <div className="profile-actions">
          <ConnectionActions {...rest} profile={p} toggled={setOpen} />
        </div>
      )}
      {menu && (
        <ConnectionMenu
          {...rest}
          target={menu}
          profile={p}
          close={() => setMenu(null)}
        />
      )}
    </div>
  );
}
