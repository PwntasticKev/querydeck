import { ContextMenu } from "./ContextMenu";
import { closePlan } from "./closePlan.mjs";
import React, { useRef, useState, useLayoutEffect } from "react";
import {
  Pin,
  PinOff,
  XCircle,
  PanelLeftClose,
  PanelRightClose,
  Layers,
  Check,
  Copy,
  Pencil,
  Search,
  SquareTerminal,
  Table2,
  X,
  RotateCcw,
} from "lucide-react";
import { Modal } from "./shared";
import "./tabTools.css";
import { contained } from "./Boundary";

export function TabActions({
  target,
  tab,
  tabs,
  change,
  duplicate,
  closeTab,
  rename,
  close,
  reopenTab,
  canReopen,
}) {
  function action(fn) {
    return () => {
      close();
      fn();
    };
  }
  return (
    <ContextMenu {...{ target, close }} name={tab.title}>
      {!tab.table && (
        <>
          <button onClick={rename}>
            <Pencil />
            Rename tab
          </button>
          <button onClick={action(() => duplicate(tab))}>
            <Copy />
            Duplicate query
          </button>
        </>
      )}
      <button onClick={action(() => change(tab.id, { pinned: !tab.pinned }))}>
        {tab.pinned ? <PinOff /> : <Pin />}
        {tab.pinned ? "Unpin tab" : "Pin tab"}
      </button>
      <hr />
      {[
        ["one", "Close tab", X],
        ["others", "Close other tabs", Layers],
        ["left", "Close tabs to the left", PanelLeftClose],
        ["right", "Close tabs to the right", PanelRightClose],
        ["all", "Close all tabs", XCircle],
      ].map(([mode, label, Glyph]) => (
        <button
          key={mode}
          disabled={!closePlan(tabs, tab.id, mode, tab.id).closing.length}
          onClick={action(() => closeTab(tab, mode))}
        >
          <Glyph />
          {label}
        </button>
      ))}
      <hr />
      <button disabled={!canReopen} onClick={action(reopenTab)}>
        <RotateCcw />
        Reopen closed tab
      </button>
      {tabs.some((t) => t.pinned || t.busy) && (
        <small>Bulk actions keep pinned and running tabs open.</small>
      )}
    </ContextMenu>
  );
}
function RenameTabDialog({ tab, change, close }) {
  const [name, set] = useState(tab.title);
  return (
    <Modal initialFocus="input" title="Rename tab" close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) {
            change(tab.id, { title: name.trim() });
            close();
          }
        }}
      >
        <label>
          Tab name
          <input
            autoFocus
            onFocus={(e) => e.target.select()}
            maxLength={80}
            value={name}
            onChange={(e) => set(e.target.value)}
          />
        </label>
        <small>
          Only the tab label changes. Your SQL and file stay the same.
        </small>
        <footer>
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button className="primary" disabled={!name.trim()}>
            Rename
          </button>
        </footer>
      </form>
    </Modal>
  );
}
function OpenTabsDialog({ tabs, tab, profiles, switchTo, close }) {
  const [text, set] = useState("");
  const [selected, pick] = useState(null);
  const list = useRef(null);
  const names = new Map(profiles.map((p) => [p.id, p.name]));
  const matches = tabs.filter((t) =>
    [t.title, names.get(t.db)].some((v) =>
      v?.toLowerCase().includes(text.trim().toLowerCase()),
    ),
  );
  const current =
    matches.find((t) => t.id === (selected ?? tab?.id)) ?? matches[0];
  useLayoutEffect(() => {
    list.current
      .querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [current?.id, text]);
  function go(t) {
    if (t) {
      close();
      switchTo(t);
    }
  }
  function keys(e) {
    if (e.nativeEvent.isComposing || !current) return;
    if (e.key === "Enter") {
      e.preventDefault();
      go(current);
      return;
    }
    if (!["ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    const delta = e.key === "ArrowDown" ? 1 : -1;
    pick(
      matches[
        (matches.indexOf(current) + delta + matches.length) % matches.length
      ].id,
    );
  }
  return (
    <Modal initialFocus="input" title="Open tabs" close={close}>
      <div className="tab-search">
        <Search size={16} />
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls="open-list"
          aria-activedescendant={current ? "option-" + current.id : undefined}
          aria-label="Find open tabs"
          placeholder="Find a tab or connection…"
          value={text}
          onKeyDown={keys}
          onChange={(e) => {
            set(e.target.value);
            pick(null);
          }}
        />
      </div>
      <div
        className="open-list"
        id="open-list"
        role="listbox"
        aria-label="Tabs"
        ref={list}
      >
        {matches.map((t) => {
          const Glyph = t.pinned ? Pin : t.table ? Table2 : SquareTerminal;
          return (
            <button
              role="option"
              id={"option-" + t.id}
              aria-selected={t === current}
              key={t.id}
              onClick={() => go(t)}
            >
              <Glyph />
              <span>{t.title}</span>
              <span>{names.get(t.db)}</span>
              {t === tab && <Check aria-label="Active" />}
            </button>
          );
        })}
      </div>
      {!matches.length && <p>No matching tabs.</p>}
    </Modal>
  );
}
export const RenameTab = contained(RenameTabDialog, "dialog");
export const OpenTabs = contained(OpenTabsDialog, "dialog");
