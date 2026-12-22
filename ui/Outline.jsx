import React, { useMemo, useState, useLayoutEffect, useRef } from "react";
import {
  ChevronDown,
  ChevronRight,
  X,
  Search,
  SquareTerminal,
  Play,
  Workflow,
  TextSelect,
  Copy,
} from "lucide-react";
import { Icon } from "./shared";
import { ContextMenu, menuPosition } from "./ContextMenu";
import { SideDivider } from "./SideDivider";
import { outline, currentStatement } from "./outline.mjs";

function inspect(sql, engine) {
  try {
    return { items: outline(sql, engine) };
  } catch (error) {
    return { items: [], message: error.message };
  }
}

// Opens the menu from a right-click or the keyboard menu key.
function menuProps(open) {
  return {
    onContextMenu: (e) => open(menuPosition(e)),
    onKeyDown: (e) => {
      if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
        e.preventDefault();
        const r = e.currentTarget.getBoundingClientRect();
        open({ x: r.left, y: r.bottom });
      }
    },
  };
}

function Entry({ item, active, jump, filter, menu }) {
  const [open, toggle] = useState(true);
  const expanded = open || !!filter;
  const matches = (p) =>
    (p.label + " " + p.detail).toLowerCase().includes(filter);
  const parts = matches(item) ? item.parts : item.parts.filter(matches);
  if (!parts.length) return null;
  return (
    <div className="statement">
      <div className="statement-name">
        <button
          aria-expanded={expanded}
          disabled={!!filter}
          aria-label={"Toggle statement at line " + item.line}
          onClick={() => toggle(!open)}
        >
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
        <button
          {...menuProps((at) => menu({ item, ...at }))}
          onClick={() => jump(item, true)}
          title="Select whole statement"
          aria-label={"Select statement at line " + item.line}
          aria-current={
            active === item || (active && !expanded) ? "true" : undefined
          }
        >
          <SquareTerminal size={14} />
          <span>
            {item.label} {item.detail}
          </span>
          <small>{item.line}</small>
        </button>
      </div>
      {expanded &&
        parts.map((part) => (
          <button
            className="clause"
            key={part.from}
            {...menuProps((at) => menu({ item, part, ...at }))}
            aria-current={active === part ? "true" : undefined}
            title={part.label + " " + part.detail}
            onClick={() => jump(part, false)}
          >
            <span>{part.label}</span>
            <span>{part.detail}</span>
            <small>{part.line}</small>
          </button>
        ))}
    </div>
  );
}

// Right-click a statement or clause to run, explain, select or copy it.
// Running selects the statement first and always shows the write review.
function OutlineMenu({
  item,
  part,
  x,
  y,
  sql,
  jump,
  run,
  busy,
  close,
  notify,
}) {
  const act = (fn) => () => {
    close();
    fn();
  };
  // A clause is copied without the statement's closing semicolon.
  const copy = (piece, label, clause) =>
    act(() => {
      const text = sql.slice(piece.from, piece.to).trim();
      navigator.clipboard
        .writeText(clause ? text.replace(/;$/, "") : text)
        .then(
          () => notify("Copied " + label),
          () => notify("Could not copy"),
        );
    });
  return (
    <ContextMenu
      target={{ x, y }}
      name={"Statement at line " + item.line}
      className="cell-menu"
      close={close}
    >
      <small>
        {item.label} {item.detail}
      </small>
      <button
        disabled={busy}
        onClick={act(() => {
          jump(item, true);
          run("current", true);
        })}
      >
        <Play />
        Run statement
      </button>
      <button
        disabled={busy}
        onClick={act(() => {
          jump(item, true);
          run("plan");
        })}
      >
        <Workflow />
        Explain statement
      </button>
      <hr />
      <button onClick={act(() => jump(item, true))}>
        <TextSelect />
        Select statement
      </button>
      <button onClick={copy(item, "statement")}>
        <Copy />
        Copy statement
      </button>
      {part && (
        <button onClick={copy(part, part.label + " clause", true)}>
          <Copy />
          Copy {part.label} clause
        </button>
      )}
    </ContextMenu>
  );
}

export default function Outline({
  sql,
  engine,
  cursor,
  jump,
  close,
  run,
  busy,
}) {
  const { items, message } = useMemo(() => inspect(sql, engine), [sql, engine]);
  const [search, find] = useState(null);
  const [menu, setMenu] = useState(null);
  const [notice, setNotice] = useState(null);
  const notify = (text) => {
    setNotice(text);
    setTimeout(() => setNotice(null), 2000);
  };
  const list = useRef();
  const current =
    (cursor.empty ? null : items.find((item) => item.from === cursor.from)) ??
    currentStatement(items, cursor.from);
  const active =
    current && current.from === cursor.from && current.to === cursor.to
      ? current
      : current?.parts.findLast((part) => part.from <= cursor.from);
  useLayoutEffect(() => {
    list.current
      ?.querySelector("[aria-current=true]")
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);
  return (
    <section
      className="outline"
      aria-label="SQL outline"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          search === null ? close() : find(null);
        }
      }}
    >
      <header>
        {search === null ? (
          <>
            <span role="status">{notice ?? "Outline"}</span>
            {!notice && <small>{items.length}</small>}
            <div className="spacer" />
            <Icon
              label="Filter outline"
              glyph={Search}
              onClick={() => find("")}
            />
          </>
        ) : (
          <input
            autoFocus
            placeholder="Filter outline…"
            aria-label="Filter outline"
            value={search}
            onChange={(e) => find(e.target.value)}
          />
        )}
        <Icon
          label={search === null ? "Close outline" : "Clear outline filter"}
          glyph={X}
          onClick={() => (search === null ? close() : find(null))}
        />
      </header>
      <div className="outline-list" ref={list}>
        {items.map((item) => (
          <Entry
            key={item.from}
            item={item}
            active={item === current ? active : null}
            jump={jump}
            menu={setMenu}
            filter={search?.toLowerCase().trim() ?? ""}
          />
        ))}
      </div>
      <p>
        {message ??
          (items.length
            ? "No matching clauses"
            : "Write SQL to see the outline.")}
      </p>
      <SideDivider side="outline" close={close} />
      {menu && (
        <OutlineMenu
          {...menu}
          {...{ sql, jump, run, busy, notify }}
          close={() => setMenu(null)}
        />
      )}
    </section>
  );
}
