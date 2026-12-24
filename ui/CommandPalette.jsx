import React, {
  useContext,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import {
  Check,
  ChevronRight,
  Eye,
  History,
  Search,
  SquareTerminal,
  Table2,
} from "lucide-react";
import { Modal } from "./shared";
import { EngineLogo } from "./Brand";
import { Preferences, shortcut } from "./Preferences";
import { commandFor } from "./preferences.mjs";
import { matchParts } from "./schema.mjs";
import {
  commandItems,
  connectionItems,
  historyItems,
  moveActive,
  readSearch,
  relationItems,
  searchPalette,
  tabItems,
} from "./palette.mjs";
import "./tabTools.css";
import "./palette.css";
import { contained } from "./Boundary";

const PAGE = 8;
const glyphs = { query: SquareTerminal, table: Table2, view: Eye };

function Glyph({ item }) {
  if (item.group === "connections") return <EngineLogo name={item.engine} />;
  const Mark =
    item.group === "commands"
      ? ChevronRight
      : item.group === "history"
        ? History
        : (glyphs[item.kind] ?? Table2);
  return <Mark aria-hidden="true" />;
}

function CommandPaletteDialog({
  profile,
  profiles,
  tabs,
  tab,
  recent,
  history,
  unavailable,
  close,
  choose,
}) {
  const { keys } = useContext(Preferences);
  const [opener] = useState(() => document.activeElement);
  const [text, setText] = useState("");
  const [picked, pick] = useState(null);
  const list = useRef(null);
  const base = useId();
  // Built once from the catalog already in memory, then only searched.
  const relations = useMemo(
    () => relationItems(profile),
    [profile.id, profile.tables],
  );
  const runs = useMemo(
    () => historyItems(history, profiles),
    [history, profiles],
  );
  const groups = searchPalette(
    [
      ...tabItems(tabs, profiles, recent, tab?.id),
      ...relations,
      ...commandItems(keys, unavailable),
      ...connectionItems(profiles, profile.id),
      ...runs,
    ],
    text,
  );
  const needle = readSearch(text).text;
  const usable = groups.flatMap((g) => g.items).filter((i) => !i.reason);
  const active = usable.find((i) => i.id === picked) ?? usable[0];
  const option = (item) => base + item.id;

  useLayoutEffect(() => {
    if (!active || active === usable[0]) list.current.scrollTop = 0;
    else
      list.current
        .querySelector('[aria-selected="true"]')
        ?.scrollIntoView({ block: "nearest" });
  }, [active?.id, text]);

  function go(item) {
    if (!item || item.reason) return;
    flushSync(close);
    // Commands and connection dialogs act on, and later return to, whatever
    // had focus before the palette. Tabs and drafts take focus themselves.
    if ((item.group === "commands" || item.dialog) && opener?.isConnected)
      opener.focus({ preventScroll: true });
    choose(item);
  }
  function onKeyDown(e) {
    if (e.nativeEvent.isComposing) return;
    if (commandFor(keys, e) === "palette") {
      e.preventDefault();
      if (!e.repeat) close();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Enter") {
      e.preventDefault();
      if (!e.repeat) go(active);
      return;
    }
    const last = usable.length - 1;
    const at = usable.indexOf(active);
    const next = {
      ArrowDown: () => moveActive(usable, active, 1),
      ArrowUp: () => moveActive(usable, active, -1),
      PageDown: () => usable[Math.min(last, at + PAGE)],
      PageUp: () => usable[Math.max(0, at - PAGE)],
    }[e.key];
    if (!next) return;
    e.preventDefault();
    pick(next()?.id ?? null);
  }
  return (
    <Modal initialFocus="input" title="Command palette" close={close}>
      <div className="palette" onKeyDown={onKeyDown}>
        <div className="tab-search">
          <Search size={16} />
          <input
            autoFocus
            role="combobox"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-controls={base}
            aria-activedescendant={active ? option(active) : undefined}
            aria-label="Search commands, tabs, tables, connections and history"
            placeholder="Search tables, tabs, commands and history…"
            spellCheck="false"
            autoComplete="off"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              pick(null);
            }}
          />
        </div>
        <div
          className="palette-list"
          id={base}
          role="listbox"
          aria-label="Results"
          ref={list}
        >
          {groups.map((group) => (
            <div
              role="group"
              key={group.id}
              aria-labelledby={base + "-" + group.id}
            >
              <div className="palette-heading" id={base + "-" + group.id}>
                {group.label}
                {group.total > group.items.length && (
                  <span>
                    {group.items.length} of {group.total.toLocaleString()}
                  </span>
                )}
              </div>
              {group.items.map((item) => (
                <button
                  type="button"
                  role="option"
                  tabIndex={-1}
                  key={item.id}
                  id={option(item)}
                  title={item.title}
                  aria-selected={item === active}
                  aria-disabled={item.reason ? true : undefined}
                  // Keep typing in the search field after a click that does
                  // nothing.
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => go(item)}
                >
                  <Glyph item={item} />
                  <span
                    className={
                      "palette-title" + (item.group === "history" ? " sql" : "")
                    }
                  >
                    {needle
                      ? matchParts(item.title, needle).map((part, i) =>
                          part.hit ? (
                            <mark key={i}>{part.text}</mark>
                          ) : (
                            part.text
                          ),
                        )
                      : item.title}
                  </span>
                  {(item.reason || item.detail) && (
                    <span className="palette-detail">
                      {item.reason || item.detail}
                    </span>
                  )}
                  {item.key && !item.reason && <kbd>{shortcut(item.key)}</kbd>}
                  {item.current && <Check aria-label="Current" />}
                </button>
              ))}
            </div>
          ))}
        </div>
        {!groups.length && (
          <p role="status">Nothing matches “{text.trim()}”.</p>
        )}
        <div className="palette-help" aria-hidden="true">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> to move
          </span>
          <span>
            <kbd>↵</kbd> to open
          </span>
          <span>
            <kbd>&gt;</kbd> for commands only
          </span>
        </div>
      </div>
    </Modal>
  );
}
export const CommandPalette = contained(CommandPaletteDialog, "dialog");
