import React, { useMemo, useState, useLayoutEffect, useRef } from "react";
import {
  ChevronDown,
  ChevronRight,
  X,
  Search,
  SquareTerminal,
} from "lucide-react";
import { Icon } from "./shared";
import { SideDivider } from "./SideDivider";
import { outline, currentStatement } from "./outline.mjs";

function inspect(sql, engine) {
  try {
    return { items: outline(sql, engine) };
  } catch (error) {
    return { items: [], message: error.message };
  }
}

function Entry({ item, active, jump, filter }) {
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

export default function Outline({ sql, engine, cursor, jump, close }) {
  const { items, message } = useMemo(() => inspect(sql, engine), [sql, engine]);
  const [search, find] = useState(null);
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
            <span>Outline</span>
            <small>{items.length}</small>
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
    </section>
  );
}
