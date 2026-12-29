import { menuPosition } from "./ContextMenu";
import { Pin } from "lucide-react";
import { dirtyDraft } from "./closePlan.mjs";
import React, { useLayoutEffect, useRef, useState } from "react";
import {
  Plus,
  ArrowLeft,
  ArrowRight,
  PanelLeft,
  SquareTerminal,
  Table2,
  X,
  Eye,
  ChevronDown,
  LoaderCircle,
} from "lucide-react";
import { useTabDrag } from "./tabDrag";
import { RenameTab, TabActions } from "./TabTools";
import { Icon, titleBarPress } from "./shared";
import { mod, useHints } from "./Preferences";

import { Switcher } from "./Switcher";

// The first line of a query tab's SQL, for its tooltip.
function sqlPreview(t) {
  if (t.table) return "";
  const line = t.sql
    ?.split("\n")
    .find((l) => l.trim())
    ?.trim();
  if (!line) return "";
  return "\n" + (line.length > 80 ? line.slice(0, 79) + "…" : line);
}

export function WorkspaceTabs({
  side,
  toggle,
  profiles,
  profile,
  tabs,
  tab,
  open,
  closeTab,
  add,
  switchTo,
  choose,
  lastTitle,
  back,
  forward,
  move,
  change,
  showTabs,
  duplicate,
  reopenTab,
  canReopen,
  linking,
}) {
  const hint = useHints();
  const strip = useRef();
  const [tool, setTool] = useState(null);
  const close = () => setTool(null);
  const drag = useTabDrag(strip, move);
  const index = tabs.findIndex((t) => t.id === tool?.id);
  const selected = tabs[index];
  function shift(i, d) {
    if (!tabs[i + d]) return;
    move(tabs[i].id, tabs[d < 0 ? i - 1 : i + 2]?.id ?? null);
    requestAnimationFrame(() => {
      const label = strip.current?.children[i + d]?.firstElementChild;
      label?.focus();
      label?.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  }
  const multi = tabs.some((t) => t.db !== profile.id);
  useLayoutEffect(() => {
    const reveal = () =>
      strip.current
        ?.querySelector(".current")
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(strip.current);
    return () => observer.disconnect();
  }, [tab?.id, multi]);
  function navigate(e, i) {
    if (e.shiftKey && ["ArrowLeft", "ArrowRight"].includes(e.key)) {
      e.preventDefault();
      shift(i, e.key === "ArrowLeft" ? -1 : 1);
      return;
    }
    if (e.key === "F2" && !tabs[i].table) {
      e.preventDefault();
      setTool({ id: tabs[i].id, rename: true });
      return;
    }
    const index = {
      ArrowRight: (i + 1) % tabs.length,
      ArrowLeft: (i + tabs.length - 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[e.key];
    if (index == null) return;
    e.preventDefault();
    switchTo(tabs[index]);
    strip.current.children[index].firstElementChild.focus();
  }
  return (
    <>
      {" "}
      <header className="tabs" onMouseDown={titleBarPress}>
        {!side && (
          <Icon
            label="Show sidebar"
            glyph={PanelLeft}
            onClick={() => toggle(true)}
          />
        )}
        {!side && (
          <Switcher
            {...{ profiles, profile, lastTitle, add, choose, linking }}
          />
        )}
        <div className="travel">
          <Icon
            label="Go back"
            glyph={ArrowLeft}
            disabled={!back}
            onClick={back ?? undefined}
          />
          <Icon
            label="Go forward"
            glyph={ArrowRight}
            disabled={!forward}
            onClick={forward ?? undefined}
          />
        </div>
        <div className="strip" ref={strip}>
          {tabs.map((t, i) => {
            const Glyph = t.busy
              ? LoaderCircle
              : t.table
                ? t.kind === "view"
                  ? Eye
                  : Table2
                : SquareTerminal;
            const dirty = dirtyDraft(t);
            const source = profiles.find((p) => p.id === t.db);
            return (
              <div
                key={t.id}
                data-id={t.id}
                onContextMenu={(e) => {
                  setTool({ id: t.id, ...menuPosition(e) });
                }}
                className={
                  (t === tab ? "current " : "") + (dirty ? "dirty" : "")
                }
              >
                <button
                  onPointerDown={(e) => drag.start(e, t.id)}
                  onAuxClick={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                      closeTab(t);
                    }
                  }}
                  onMouseDown={(e) => {
                    if (e.button === 1) e.preventDefault();
                  }}
                  title={
                    t.title +
                    " · " +
                    source?.name +
                    (t.busy ? " · Running" : "") +
                    (t.pinned ? " · Pinned" : "") +
                    (dirty ? " · Unsaved" : "") +
                    (i < 9 ? " · " + mod + (i + 1) : "") +
                    " · Drag or Shift + ←/→ to move" +
                    sqlPreview(t)
                  }
                  aria-label={t.title}
                  aria-description={[
                    source?.name,
                    t.pinned && "Pinned",
                    t.busy && "Running",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  aria-pressed={t === tab}
                  onClick={(e) => {
                    if (!drag.ignoreClick(e) && t !== tab) switchTo(t);
                  }}
                  onKeyDown={(e) => navigate(e, i)}
                >
                  {t.pinned && !t.busy ? (
                    <Pin aria-label="Pinned" size={15} />
                  ) : (
                    <Glyph size={15} />
                  )}
                  <span className="tab-text">
                    <span>{t.title}</span>
                    {multi && <small>{source?.name}</small>}
                  </span>
                </button>
                <Icon
                  label={"Close " + t.title}
                  title={
                    "Close " + t.title + (t === tab ? hint("closeTab") : "")
                  }
                  glyph={X}
                  disabled={t.busy}
                  onClick={() => closeTab(t)}
                />
              </div>
            );
          })}
        </div>
        {tabs.length > 1 && (
          <Icon
            className="icon tab-list-button"
            label="Open tabs"
            title={"Find open tabs" + hint("showTabs")}
            glyph={ChevronDown}
            onClick={showTabs}
          />
        )}
        <Icon
          glyph={Plus}
          label="New query"
          title={"New query" + hint("openTab")}
          onClick={() => (profile.tables ? open(profile.id) : choose(profile))}
        />
        <div className="spacer" />
      </header>
      {selected &&
        (tool.rename ? (
          <RenameTab tab={selected} {...{ change, close }} />
        ) : (
          <TabActions
            tab={selected}
            target={tool}
            tabs={tabs}
            change={change}
            rename={() => setTool({ id: selected.id, rename: true })}
            {...{ close, duplicate, closeTab, reopenTab, canReopen }}
          />
        ))}
    </>
  );
}
