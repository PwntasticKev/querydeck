import React, { useState, useMemo, useDeferredValue } from "react";
import {
  CheckCircle2,
  XCircle,
  Ban,
  LoaderCircle,
  Pin,
  PinOff,
  Trash2,
  Search,
  ArrowUpRight,
  Copy,
  FilePlus2,
} from "lucide-react";
import { Icon, Modal } from "./shared";
import { ContextMenu, menuPosition } from "./ContextMenu";
import { EngineLogo } from "./Brand";
import {
  historySources,
  search,
  compatible,
  finish,
  locationFor,
} from "./navigation.mjs";
import "./history.css";
import { contained } from "./Boundary";

const states = {
  Running: LoaderCircle,
  Completed: CheckCircle2,
  Failed: XCircle,
  Cancelled: Ban,
};
const time = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
});
function duration(ms) {
  return ms >= 1000 ? (ms / 1000).toFixed(2) + " s" : ms.toFixed(1) + " ms";
}
function Details({ item, pinned, profiles, tabs, record, draft, jump }) {
  const p = profiles.find((p) => p.id === item.db);
  const original = tabs.find((t) => t.id === item.tab && t.db === item.db);
  const match = compatible(item, p);
  const Glyph = states[item.status];
  return (
    <section className="history-detail">
      <div className="history-line">
        <EngineLogo name={item.engine} />
        <span className="history-name">{item.name}</span>
        <div className="spacer" />
        <Icon
          label={item.pinned ? "Unpin query" : "Pin query"}
          disabled={!item.pinned && pinned >= 20}
          title={
            item.pinned
              ? "Unpin query"
              : pinned >= 20
                ? "Unpin a query first (20 pins per session)"
                : "Pin query for this session"
          }
          glyph={item.pinned ? PinOff : Pin}
          onClick={() =>
            record((h) => finish(h, item.id, { pinned: !item.pinned }))
          }
        />
        <Icon
          label="Remove from history"
          glyph={Trash2}
          onClick={() => record((h) => h.filter((x) => x.id !== item.id))}
        />
      </div>
      <div className="history-origin">
        {item.engine} · {item.address}
        {item.location !== item.address && item.engine !== "SQLite" && (
          <div>Last known scope · {item.location}</div>
        )}
      </div>
      <div className="history-line history-stats">
        <Glyph size={15} className={item.status} />
        {item.status}
        {item.ms != null && <span>{duration(item.ms)}</span>}{" "}
        {item.summary && <span>{item.summary}</span>}
        <span>{item.title}</span>
      </div>
      <pre tabIndex={0}>{item.sql}</pre>
      {item.error && <div className="history-error">{item.error}</div>}
      {!match && (
        <p>
          {p ? "Connection details changed." : "Connection removed."} Select the
          SQL above to copy it.
        </p>
      )}
      {match && p.tables && item.location !== locationFor(p) && (
        <p>
          The current database context differs from this run. Check the target
          before running the draft.
        </p>
      )}
      <footer>
        {original && (
          <button
            onClick={() => jump(original)}
            title={"Return to " + item.title + " without changing the editor"}
          >
            <ArrowUpRight size={15} />
            Go to tab
          </button>
        )}
        <button
          className="primary"
          disabled={!match}
          onClick={() => draft(item)}
        >
          {match && !p.tables ? "Reconnect for draft" : "Open as draft"}
        </button>
      </footer>
    </section>
  );
}
function HistoryDialog({ history, close, ...actions }) {
  const [text, setText] = useState(""),
    [db, filter] = useState("all"),
    [status, setStatus] = useState("all"),
    [chosen, choose] = useState(null),
    [clear, confirmClear] = useState(false),
    [menu, setMenu] = useState(null),
    [notice, setNotice] = useState(null);
  const term = useDeferredValue(text);

  const sources = historySources(history);
  const pinned = history.filter((x) => x.pinned).length;
  const filterDb = sources.some(([id]) => id === db) ? db : "all";
  const items = useMemo(
    () => search(history, term, filterDb, status),
    [history, term, filterDb, status],
  );
  const item = items.find((x) => x.id === chosen) ?? items[0];
  const reset = () => {
    choose(null);
    confirmClear(false);
  };
  return (
    <Modal initialFocus="input" title="Query history" close={close}>
      <div className="history-panel">
        <div className="history-controls">
          <div>
            <Search size={15} />
            <input
              type="search"
              autoFocus
              placeholder="Search SQL, connection or error"
              aria-label="Search history"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                reset();
              }}
            />
          </div>
          <select
            aria-label="Filter by connection"
            value={filterDb}
            onChange={(e) => {
              filter(e.target.value);
              reset();
            }}
          >
            <option value="all">All connections</option>
            {sources.map(([id, name]) => (
              <option value={id} key={id}>
                {name}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter by status"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              reset();
            }}
          >
            {["all", "Pinned", ...Object.keys(states)].map((s) => (
              <option key={s} value={s}>
                {s === "all" ? "All runs" : s}
              </option>
            ))}
          </select>
        </div>
        {item ? (
          <div className="history-body">
            <div
              className="history-list"
              key={JSON.stringify([db, status, term])}
            >
              {items.map((x) => {
                const Glyph = states[x.status];
                return (
                  <button
                    key={x.id}
                    className="history-item"
                    aria-description={x.status}
                    aria-pressed={item.id === x.id}
                    onClick={() => choose(x.id)}
                    onContextMenu={(e) => {
                      choose(x.id);
                      setMenu({ item: x, ...menuPosition(e) });
                    }}
                    title="Double-click to open as a draft"
                    onDoubleClick={() => {
                      const p = actions.profiles.find((p) => p.id === x.db);
                      if (compatible(x, p)) actions.draft(x);
                    }}
                  >
                    <span className="history-line">
                      <Glyph size={14} className={x.status} />
                      <span>{x.name}</span>
                      {x.pinned && <Pin size={13} />}
                      <div className="spacer" />
                      <time>{time.format(x.started)}</time>
                    </span>
                    <code>{x.sql.slice(0, 260).trim()}</code>
                  </button>
                );
              })}
            </div>
            <Details key={item.id} item={item} pinned={pinned} {...actions} />
          </div>
        ) : (
          <p className="history-empty">
            {history.length
              ? "No matching queries."
              : "Run a query to see it here."}
          </p>
        )}
        <div className="history-line history-note">
          {clear ? (
            <>
              <span>Clear unpinned runs?</span>
              <div className="spacer" />
              <button onClick={() => confirmClear(false)}>Cancel</button>
              <button
                className="danger"
                onClick={() => {
                  actions.record((h) => h.filter((x) => x.pinned));
                  filter("all");
                  setStatus("all");
                  setText("");
                  reset();
                }}
              >
                Clear unpinned
              </button>
            </>
          ) : (
            <>
              <span role="status">
                {notice ??
                  items.length +
                    " of " +
                    history.length +
                    " · Last 100 runs, kept on this computer"}
              </span>
              <div className="spacer" />
              <button
                disabled={!history.some((x) => !x.pinned)}
                onClick={() => confirmClear(true)}
              >
                Clear history
              </button>
            </>
          )}
        </div>
      </div>
      {menu && (
        <HistoryMenu
          {...menu}
          pinned={pinned}
          close={() => setMenu(null)}
          notify={(text) => {
            setNotice(text);
            setTimeout(() => setNotice(null), 2000);
          }}
          {...actions}
        />
      )}
    </Modal>
  );
}

// Right-click a run for the same actions as its detail pane, plus Copy SQL.
function HistoryMenu({
  item,
  x,
  y,
  close,
  notify,
  pinned,
  profiles,
  tabs,
  record,
  draft,
  jump,
}) {
  const p = profiles.find((p) => p.id === item.db);
  const original = tabs.find((t) => t.id === item.tab && t.db === item.db);
  const match = compatible(item, p);
  const act = (fn) => () => {
    close();
    fn();
  };
  return (
    <ContextMenu
      target={{ x, y }}
      name={item.name}
      className="cell-menu"
      close={close}
    >
      <small>{item.sql.slice(0, 60).trim()}</small>
      <button disabled={!match} onClick={act(() => draft(item))}>
        <FilePlus2 />
        {match && !p.tables ? "Reconnect for draft" : "Open as draft"}
      </button>
      {original && (
        <button onClick={act(() => jump(original))}>
          <ArrowUpRight />
          Go to tab
        </button>
      )}
      <button
        onClick={act(() =>
          navigator.clipboard.writeText(item.sql).then(
            () => notify("Copied SQL"),
            () => notify("Could not copy. Select the SQL to copy it."),
          ),
        )}
      >
        <Copy />
        Copy SQL
      </button>
      <hr />
      <button
        disabled={!item.pinned && pinned >= 20}
        onClick={act(() =>
          record((h) => finish(h, item.id, { pinned: !item.pinned })),
        )}
      >
        {item.pinned ? <PinOff /> : <Pin />}
        {item.pinned ? "Unpin" : "Pin for this session"}
      </button>
      <button
        className="danger"
        onClick={act(() => record((h) => h.filter((x) => x.id !== item.id)))}
      >
        <Trash2 />
        Remove from history
      </button>
    </ContextMenu>
  );
}
export default contained(HistoryDialog, "dialog");
