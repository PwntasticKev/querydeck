import { SquareTerminal } from "lucide-react";
import { closePlan } from "./closePlan.mjs";
import { moveTab } from "./tabOrder.mjs";
import { OpenTabs } from "./TabTools";
import History from "./History";
import {
  visit,
  step,
  resume,
  append,
  entry,
  finish,
  compatible,
  identity,
} from "./navigation.mjs";
import React, {
  useState,
  createRef,
  useRef,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

import { Updates } from "./Updates";
import { savedUrl, storedProfiles, windows } from "./engines.mjs";
import { sshRequest } from "./ssh.mjs";
import {
  Editor,
  Grid,
  Message,
  Sidebar,
  TextMenu,
  WorkspaceTabs,
} from "./panes";
import { Boundary, Stopped } from "./Boundary";
import { noteError, watchErrors } from "./diagnostics.mjs";
import {
  beginRestore,
  finishRestore,
  keepUnrestored,
  setAside,
  unfinishedRestore,
} from "./recovery.mjs";
import { Files } from "./Files";
import { changesSchema, reviewReason } from "./manual.mjs";
import { neighbor } from "./preferences.mjs";
import { EmptyState } from "./shared";
import Connect from "./Connect";
import { call, save, saved, cancelRequest, crashes } from "./ipc";
import { useSaved, flushSaved } from "./useSaved";
import { Exports } from "./Exports";
import { useExports } from "./useExports";
import { nextAnchor } from "./tableTools.mjs";
import { candidate } from "./origin.mjs";
import { duplicateProfile, editProfile, mergeProfiles } from "./profiles.mjs";
import { rememberClosed, takeClosed } from "./closedTabs.mjs";
import {
  snapshotSession,
  restoreSession,
  snapshotHistory,
  restoreHistory,
  highestId,
} from "./session.mjs";
import { useProjects } from "./useProjects";
import { projectConnection } from "./projects.mjs";
import { ProjectModals } from "./ProjectDialogs";
import { useWorkspaceKeys, useSidebar } from "./workspace";
import { useStableHandlers } from "./stable";
import { useTransactions } from "./Transaction";
import {
  disconnectNote,
  leavesOpen,
  quitWarning,
  visibleState,
} from "./transaction.mjs";
import { SchemaPicker } from "./SchemaPicker";
import { canSwitch } from "./schemaSwitch.mjs";
import { CommandPalette } from "./CommandPalette";
import { Lost, Reconnected, Trouble } from "./Lost";
import { useKeepConnected } from "./useKeepConnected";
import { lastingNotes, needsSecret } from "./keepConnected.mjs";
import { useRecovery } from "./useRecovery";
import { connectionLabel, signInRefused, writeLock } from "./safety.mjs";
import "./style.css";
import "./studio.css";
import {
  Preferences,
  usePreferences,
  shortcut,
  paintStoredTheme,
} from "./Preferences";
import Settings from "./Settings";
import "./settings.css";

// QueryDeck supplies its own menus. Keep the event available to those handlers.
window.addEventListener("contextmenu", (event) => event.preventDefault(), true);

const example = `select
  id, name, email, city,
  status, orders, joined_at
from customers
where joined_at >= '2024-01-01'
order by id
limit 100;`;
const sample = { id: "sample", engine: "SQLite", name: "Storefront" };
// Stands in while no connection exists. It is never listed or stored.
const noProfile = { id: "", engine: "SQLite", name: "No connection" };
const SAMPLE_REMOVED = "sampleRemoved";
let sequence = 0;
const uid = () => String(++sequence);
const query = (db, sql = "") => ({
  id: uid(),
  editor: createRef(),
  gridView: createRef(),
  db,
  sql,
  title: "Query " + sequence,
});

const catalog = async (db) => (await call("catalog", { db })).data.rows;
async function execute(db, sql, profile, onStart) {
  const source = candidate(sql, profile.engine, null, profile.tables);
  const { data, ms } = await call("query", { db, sql, source }, onStart);
  const verified =
    data.target &&
    source === candidate(sql, profile.engine, data, profile.tables);
  return {
    grid: data,
    ms,
    fields: verified ? data.fields : [],
    source: verified ? source : null,
    ran: sql,
    resultEdited: false,
  };
}
async function sessionScope(p) {
  if (p.engine === "SQLite") return;
  try {
    return (await call("scope", { db: p.id })).data;
  } catch {
    return "Scope unavailable";
  }
}
const updateProbe = new EventTarget();
let release = {};
function subscribe(listener) {
  updateProbe.addEventListener("change", listener);
  return () => updateProbe.removeEventListener("change", listener);
}
function publish(value) {
  release = value;
  updateProbe.dispatchEvent(new Event("change"));
}
function Workspace({ prefs, style, theme, side, children }) {
  return (
    <Preferences.Provider value={prefs}>
      <div
        style={style}
        className={
          "app " +
          (windows ? "windows " : "") +
          (theme === "dimmed" ? "dark dimmed" : theme) +
          (side ? " expanded" : "")
        }
      >
        {children}
      </div>
    </Preferences.Provider>
  );
}
// Credentials from this run, for connections whose password the user chose
// not to save. Memory only: passwords are never written to saved profiles.
const sessionLogins = new Map();
const loginKey = (p) => JSON.stringify([savedUrl(p), p.ca, p.ssh ?? null]);

const withRefs = (t) => ({ ...t, editor: createRef(), gridView: createRef() });
// Launch already ran the sample query, so a restored tab holding that same
// query shows its rows again instead of an empty grid.
const withSampleResult = (t, first) =>
  first && t.db === first.db && t.sql === first.sql
    ? {
        ...t,
        grid: first.grid,
        ms: first.ms,
        fields: first.fields,
        source: first.source,
        ran: first.ran,
        resultEdited: false,
      }
    : t;
function App({ demo, first, session, notice }) {
  const updateInfo = useSyncExternalStore(subscribe, () => release);
  const [profiles, setProfiles] = useState(() => [
    ...storedProfiles(saved("profiles", [])),
    ...(demo ? [demo] : []),
  ]);
  // Drafts from the last session come back; the sample tab is only the
  // starting point when there is nothing to restore.
  const [tabs, setTabs] = useState(() =>
      session?.tabs.length
        ? session.tabs.map((t) => withRefs(withSampleResult(t, first)))
        : first
          ? [first]
          : [],
    ),
    [route, navigate] = useState(() =>
      visit(undefined, session?.tabs.length ? session.current : first?.id),
    );
  const [closed, setClosed] = useState([]);
  const [emptyDb, setEmptyDb] = useState("sample");
  const active = route.current;
  const select = (id) => navigate((previous) => visit(previous, id));
  const { prefs, change: configure, theme, style } = usePreferences();
  const { side, toggle, dismiss, overlay } = useSidebar();
  const projectState = useProjects(profiles, update);
  const [opening, setOpening] = useState(null);
  const [dialog, modal] = useState(notice ? { message: notice } : null),
    [history, record] = useState(() => restoreHistory(saved("history", [])));
  const runNumber = useRef(highestId(history.map((item) => item.id)));
  useSaved(
    "session",
    useMemo(() => snapshotSession(tabs, route.current), [tabs, route.current]),
  );
  const exports = useExports((db, name, { crashed, message }) => {
    if (crashed)
      return endCrashed(
        db,
        `QueryDeck hit an internal error while exporting ${name} and closed this connection. No file was changed. Reconnect to continue.`,
      );
    // Exports waiting behind a crash find the connection already closed.
    if (profiles.find((p) => p.id === db)?.tables)
      retire(db, draftTab(db), message);
  });
  // The native window asks before quitting. Answer at once unless an open
  // transaction or a running query would be lost.
  const quitState = useRef();
  quitState.current = { profiles, tabs, exports: exports.running.length };
  useEffect(() => {
    const answer = (op) => {
      if (op === "quit") flushSaved();
      window.ipc.postMessage(JSON.stringify({ op }));
    };
    window.requestQuit = () => {
      const warning = quitWarning(
        quitState.current.profiles,
        quitState.current.tabs,
        quitState.current.exports,
      );
      if (!warning) return answer("quit");
      modal({
        label: "Quit",
        message: warning,
        action: () => answer("quit"),
        cancel: () => answer("stay"),
      });
    };
    return () => delete window.requestQuit;
  }, []);
  // This runs after the first screen is in place, so the restore worked.
  useEffect(() => {
    const timer = setTimeout(() => finishRestore(localStorage));
    return () => clearTimeout(timer);
  }, []);
  useSaved(
    "history",
    useMemo(() => snapshotHistory(history), [history]),
    0,
  );
  const tab = tabs.find((t) => t.id === active) ?? tabs.at(-1);
  const profile =
    profiles.find((p) => p.id === (tab?.db ?? emptyDb)) ??
    profiles.find((p) => p.id === "sample") ??
    profiles[0] ??
    noProfile;
  function error(message) {
    modal({ message });
  }
  function change(id, patch) {
    setTabs((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
  }
  function update(list) {
    setProfiles(list);
    save("profiles", storedProfiles(list));
  }
  async function refresh(db) {
    try {
      const p = profiles.find((p) => p.id === db);
      if (!p?.tables) return;
      const scope = await sessionScope(p);
      const tables = await catalog(db);
      setProfiles((prev) =>
        prev.map((p) =>
          p.id === db && p.tables
            ? { ...p, tables, scope, revision: (p.revision ?? 0) + 1 }
            : p,
        ),
      );
    } catch (e) {
      if (!e.lost) error(e.message);
    }
  }
  useRecovery(setProfiles);
  const keep = useKeepConnected({
    enabled: prefs.autoConnect,
    profiles,
    held: [opening, dialog?.initial?.id].filter(Boolean),
    link,
    fail(id, trouble) {
      setProfiles((list) =>
        list.map((p) => {
          if (p.id !== id || p.tables) return p;
          if (!p.lost) return { ...p, trouble };
          return { ...p, lost: { ...p.lost, failure: trouble.message } };
        }),
      );
    },
    // The connection in front is the one about to be used, so find out now
    // whether it survived. A loss is reported like any other.
    wake() {
      check(profile);
    },
  });
  // Rust asks the server only when the session has been idle for a while.
  function check(p) {
    const busy = tabs.some((t) => t.db === p.id && t.busy);
    if (prefs.autoConnect && p.tables && p.engine !== "SQLite" && !busy)
      call("ping", { db: p.id }).catch(() => {});
  }
  const connecting = [...keep.linking, ...(opening ? [opening] : [])];
  // Reading again is safe when the request never reached the server. Waits
  // for the connection to come back and says whether to send it once more.
  async function sendAgain(e, db, scope) {
    if (!e.lost || e.lost.sent || !(await keep.back(db))) return false;
    return scope === current.find(db)?.scope;
  }
  const current = useStableHandlers({
    find: (id) => profiles.find((p) => p.id === id),
  });
  const transactions = useTransactions({
    profiles,
    tabs,
    setProfiles,
    modal,
    error,
    refresh,
  });
  async function load(t, offset = 0, jump = false, browse = t.browse) {
    const loading = Symbol();
    change(t.id, { busy: true, error: null, loading });
    const finish = (patch) =>
      setTabs((prev) =>
        prev.map((current) =>
          current.id === t.id && current.loading === loading
            ? { ...current, ...patch, loading: null, busy: false }
            : current,
        ),
      );
    try {
      const { db, table } = t;

      const after =
        jump || browse
          ? undefined
          : nextAnchor(t, offset, profiles.find((p) => p.id === db)?.engine);
      const request = { db, table, offset, after, browse };
      const scope = profiles.find((p) => p.id === db)?.scope;
      const { data, ms } = await call("page", request).catch(async (e) => {
        if (await sendAgain(e, db, scope)) return call("page", request);
        throw e;
      });
      if (jump && offset && !data.rows.length) {
        finish({});
        return "No rows on that page. Try a smaller page number.";
      }
      finish({
        fields: data.fields,
        grid: data,
        offset,
        after,
        browse,
        ms,
      });
    } catch (e) {
      if (jump) {
        finish({});
        return e.message;
      }
      // Rows already on screen outlive the session that read them.
      finish(e.lost && t.grid ? {} : { error: e.message, grid: null });
    }
  }
  function open(db, table, kind, sql = "", title, view) {
    const existing =
      table && tabs.find((t) => t.db === db && t.table === table);
    const t =
      existing ||
      (table
        ? { id: uid(), db, table, title: table, kind, gridView: createRef() }
        : title
          ? { ...query(db, sql), title, savedSql: sql }
          : query(db, sql));
    if (!existing) setTabs((prev) => [...prev, t]);
    if (view && table) {
      if (t.busy) return error("Wait for this table to finish loading.");
      change(t.id, {
        gridView: {
          current: {
            schema: view === "structure" || view === "edit",
            edit: view === "edit",
            project: view === "project",
          },
        },
        viewKey: uid(),
      });
    }
    select(t.id);
    if (overlay) dismiss();
    if (table && !t.busy && (view || t.id !== tab?.id)) load(t, t.offset);
  }
  const { recoverRoute } = useStableHandlers({
    recoverRoute(db, id) {
      if (tab?.db === db && tab.table) select(id);
    },
  });
  const draftTab = (db) => tabs.find((t) => t.db === db && !t.table)?.id;
  // Keep drafts, discard results that belong to the retired session.
  function retire(db, id, message) {
    recoverRoute(db, id);
    setProfiles((list) =>
      list.map((p) =>
        p.id === db
          ? { ...p, retired: true, tables: undefined, transaction: null }
          : p,
      ),
    );
    setTabs((list) =>
      list
        .filter((t) => t.db !== db || !t.table)
        .map((t) =>
          t.db === db
            ? {
                ...t,
                grid: null,
                source: null,
                fields: [],
                error: message,
              }
            : t,
        ),
    );
  }
  // Loading a table or saving a cell can also end in a crash. Query runs
  // report theirs in the tab, where the editor offers Reconnect, and exports
  // report theirs through useExports.
  const { crashed, reopen } = useStableHandlers({
    reopen: reconnect,
    crashed({ detail: { op, db, message } }) {
      if (!["query", "exporttable", "exportquery"].includes(op))
        endCrashed(db, message);
    },
  });
  function endCrashed(db, message) {
    const p = profiles.find((p) => p.id === db);
    if (!p?.tables) return;
    retire(db, draftTab(db), message);
    modal({ message, label: "Reconnect", action: () => reopen(p) });
  }
  useEffect(() => {
    crashes.addEventListener("crash", crashed);
    return () => crashes.removeEventListener("crash", crashed);
  }, []);
  async function run(sql, plan = false) {
    const { id, db } = tab;
    // The previous result stays on screen, inert, until the new one lands,
    // so a quick rerun swaps results instead of flashing an empty grid.
    change(id, { busy: true, error: null });
    const replace = (patch) =>
      setTabs((prev) =>
        prev.map((t) =>
          t.id === id
            ? {
                ...t,
                ...patch,
                gridView: createRef(),
                resultVersion: (t.resultVersion ?? 0) + 1,
                plan: plan ? sql : null,
                busy: false,
                requestId: null,
              }
            : t,
        ),
      );
    const item = entry(++runNumber.current, profile, tab, sql);
    const started = performance.now();
    record((prev) => append(prev, item));
    function complete(status, details) {
      const ms = performance.now() - started;
      record((prev) => finish(prev, item.id, { status, ms, ...details }));
    }
    try {
      const send = async () => {
        // At launch the connection may still be opening.
        await keep.pending(db);
        return execute(db, sql, profile, (requestId) =>
          change(id, { requestId, cancelling: false }),
        );
      };
      const result = await send().catch(async (e) => {
        // Anything that could write waits for the user to run it again.
        const reads = !plan && !reviewReason(sql);
        if (!reads || visibleState(profile.transaction)) throw e;
        if (!(await sendAgain(e, db, profile.scope))) throw e;
        dismissRecovered(db);
        return send();
      });
      const { rows, columns, truncated, affected } = result.grid;
      complete("Completed", {
        summary: columns.length
          ? rows.length +
            (truncated ? "+" : "") +
            (rows.length === 1 ? " row" : " rows")
          : affected + " affected",
      });
      replace({ ...result, error: null });
      setProfiles((list) =>
        list.map((p) =>
          p.id === db ? { ...p, began: leavesOpen(sql, p.began) } : p,
        ),
      );
    } catch (e) {
      complete(e.cancelled || e.queued ? "Cancelled" : "Failed", {
        error: e.message,
      });
      if (e.queued)
        change(id, { busy: false, error: e.message, requestId: null });
      else if (e.lost)
        // The banner explains it. Earlier results stay to be read or copied.
        setTabs((prev) =>
          prev.map((t) =>
            t.id === id
              ? {
                  ...t,
                  busy: false,
                  requestId: null,
                  error: t.grid || !e.lost.sent ? null : e.message,
                }
              : t,
          ),
        );
      else replace({ error: e.message, grid: null, source: null, fields: [] });
      if (e.retired) {
        retire(db, id, e.message);
        return;
      }
      if (e.queued || e.lost) return;
    }
    await transactions.track(db);
    if (!plan && changesSchema(sql)) await refresh(db);
  }
  async function cancelQuery() {
    const { id, db, requestId } = tab;
    if (!requestId || tab.cancelling) return;
    change(id, { cancelling: true });
    try {
      await cancelRequest(db, requestId);
    } catch (e) {
      setTabs((prev) =>
        prev.map((t) =>
          t.id === id && t.requestId === requestId
            ? { ...t, cancelling: false, error: e.message }
            : t,
        ),
      );
    }
  }
  function guardDrafts(p) {
    if (!p.id) return;
    const original = profiles.find((x) => x.id === p.id);
    if (
      (dialog?.draft && !compatible(dialog.draft, p)) ||
      (tabs.some((t) => t.db === p.id) &&
        (!original || identity(original) !== identity(p)))
    )
      throw new Error(
        "Keep the original connection details for these drafts. Use a new connection for a different destination.",
      );
  }
  function dismissRecovered(id) {
    setProfiles((list) =>
      list.map((p) => (p.id === id ? { ...p, recovered: undefined } : p)),
    );
  }
  // Opens a session and reads what the sidebar shows. `save` is whether to
  // keep the login that worked, and is left out to change nothing.
  async function openSession(p, { url, secret, save: keepLogin }) {
    const uses = p.savedLogin || keepLogin !== undefined;
    let opened = false;
    try {
      const { data } = await call("open", {
        db: p.id,
        url,
        existing: !p.fresh,
        ca: p.ca,
        ssh: sshRequest(p.ssh, secret),
        readOnly: !!p.readOnly,
        login: uses ? { id: p.id, save: keepLogin } : undefined,
      });
      opened = true;
      sessionLogins.set(p.id, { key: loginKey(p), url, secret });
      return {
        retired: false,
        lost: undefined,
        trouble: undefined,
        recovered: undefined,
        transaction: null,
        began: undefined,
        scope: await sessionScope(p),
        tables: await catalog(p.id),
        login: data,
      };
    } catch (e) {
      // While a session is lost its worker keeps saying so.
      if (opened || !p.lost) await call("close", { db: p.id });
      // A new connection that is not kept must not leave its password behind.
      if (opened && p.fresh && keepLogin)
        await call("forget", { db: p.id }).catch(() => {});
      throw e;
    }
  }
  function loginFor(p) {
    const login = sessionLogins.get(p.id);
    return login?.key === loginKey(p)
      ? { url: login.url, secret: login.secret }
      : { url: savedUrl(p), secret: "" };
  }
  // Table tabs name relations in the schema a lost session used.
  const isStale = (t, lost, scope) =>
    !!lost && lost.scope !== scope && t.db === lost.id && !!t.table;
  // Opens a connection in the background. Nothing on screen moves.
  async function link(p) {
    const login = loginFor(p);
    if (needsSecret(p, login)) throw new Error("Enter the SSH password.");
    const { login: _, ...live } = await openSession(p, login);
    // Disconnected or removed while it was opening.
    if (keep.stopped(p.id) || !current.find(p.id)) {
      await call("close", { db: p.id });
      return;
    }
    const lost = p.lost ? p : null;
    const notes = lastingNotes(p.lost);
    // Whoever waited for this reads the result as soon as it returns.
    flushSync(() => {
      setProfiles((list) =>
        list.map((x) =>
          x.id === p.id
            ? { ...x, ...live, recovered: notes.length ? notes : undefined }
            : x,
        ),
      );
      setTabs((prev) => prev.filter((t) => !isStale(t, lost, live.scope)));
    });
  }
  async function connect(p, url, secret, remember) {
    guardDrafts(p);
    const id = p.id || "db-" + Date.now();
    const lost = profiles.find((x) => x.id === id && x.lost);
    const server = p.engine !== "SQLite";
    const { login, ...live } = await openSession(
      { ...p, id, fresh: !p.id, lost: lost?.lost },
      { url, secret, save: server ? remember : undefined },
    );
    keep.resume(id);
    // `remember` is left out when nobody was asked.
    const savedLogin =
      remember === undefined || !server
        ? p.savedLogin
        : remember
          ? login?.saved || undefined
          : false;
    const next = { ...p, id, ...live, savedLogin };
    const replace = (list) =>
      p.id ? list.map((x) => (x.id === id ? next : x)) : [next, ...list];
    setProfiles(replace);
    save("profiles", storedProfiles(replace(profiles)));
    modal(
      login?.unsaved
        ? {
            message: `Connected, but the password could not be saved. QueryDeck will ask for it again next time. ${login.unsaved}`,
          }
        : null,
    );
    if (dialog?.draft) return open(id, null, null, dialog.draft.sql);
    const kept = tabs.filter((t) => !isStale(t, lost, next.scope));
    if (kept.length < tabs.length)
      setTabs((prev) => prev.filter((t) => !isStale(t, lost, next.scope)));
    const previous = resume(route, kept, id);
    if (!previous) open(id);
    else if (previous.id !== route.current) switchTo(previous);
    else if (previous.table && !previous.grid) load(previous, previous.offset);
  }
  // Stores an edited connection, and its password when one was typed.
  async function saveEdit({ profile: edited, url, secret }, remember) {
    guardDrafts(edited);
    // One already opening would come up with the old details.
    await keep.pending(edited.id);
    const before = current.find(edited.id);
    // Checks the details before anything is stored.
    editProfile(profiles, edited);
    if (before?.tables) {
      if (visibleState(before.transaction) || before.began)
        throw new Error(
          "Commit or roll back the open transaction before saving. Saving reconnects.",
        );
      if (tabs.some((t) => t.db === edited.id && t.busy))
        throw new Error(
          "A request is running on this connection. Wait for it to finish before saving.",
        );
    }
    let { savedLogin } = before ?? {};
    const server = edited.engine !== "SQLite";
    const typed = server && (secret || url !== savedUrl(edited));
    // The password store can refuse, so it goes before the session ends.
    if (server && remember) {
      const ssh = sshRequest(edited.ssh, secret);
      if (typed || savedLogin) {
        const { data } = await call("remember", { db: edited.id, url, ssh });
        savedLogin = data.saved || undefined;
      } else savedLogin = undefined;
    } else if (server) {
      if (savedLogin) await call("forget", { db: edited.id });
      savedLogin = false;
    }
    if (before?.tables) await call("close", { db: edited.id });
    // The password just typed replaces the one used earlier in this run.
    if (typed)
      sessionLogins.set(edited.id, { key: loginKey(edited), url, secret });
    update(editProfile(profiles, { ...edited, savedLogin }));
    // One the user closed stays closed.
    if (before?.tables || before?.trouble) keep.resume(edited.id);
    modal(null);
  }
  const closeActions = useStableHandlers({
    apply(plan) {
      const ids = new Set(plan.closing.map((t) => t.id));
      const live = new Map(tabs.map((t) => [t.id, t]));
      if (
        plan.closing.some((original) => {
          const t = live.get(original.id);
          return (
            !t ||
            t.busy ||
            t.sql !== original.sql ||
            t.pinned !== original.pinned
          );
        })
      )
        return error("The tabs changed. Review them and try again.");
      setClosed((stack) =>
        rememberClosed(
          stack,
          tabs,
          plan.closing.map((t) => live.get(t.id)),
        ),
      );
      if (ids.has(tab?.id)) {
        const next =
          tabs.find((t) => t.id === plan.next?.id) ??
          tabs.find((t) => !ids.has(t.id));
        if (next) switchTo(next);
        else {
          setEmptyDb(profile.id);
          navigate(visit());
        }
      }
      setTabs((prev) => prev.filter((t) => !ids.has(t.id)));
    },
  });
  // Brings back the most recently closed tab whose connection is open.
  function reopenTab() {
    const connected = (db) => !!profiles.find((p) => p.id === db)?.tables;
    const { entry, rest } = takeClosed(closed, connected);
    if (!entry) {
      if (closed.length)
        error("Reconnect to reopen the tabs you closed on that connection.");
      return;
    }
    setClosed(rest);
    if (entry.table) return open(entry.db, entry.table, entry.kind);
    const t = {
      ...query(entry.db, entry.sql),
      title: entry.title,
      savedSql: entry.savedSql,
      pinned: entry.pinned,
    };
    setTabs((prev) => [
      ...prev.slice(0, entry.index),
      t,
      ...prev.slice(entry.index),
    ]);
    select(t.id);
    if (overlay) dismiss();
  }
  function closeTab(t, mode = "one") {
    if (mode === "one" && t.busy)
      return error("Wait for this request to finish before closing its tab.");
    const plan = closePlan(tabs, t.id, mode, tab?.id);
    const count = plan.dirty.length;
    const action = () => closeActions.apply(plan);
    if (!count) return action();
    modal({
      label: count === 1 ? "Discard draft" : "Discard " + count + " drafts",
      message: (
        <>
          Close {plan.closing.length}{" "}
          {plan.closing.length === 1 ? "tab" : "tabs"} and discard unsaved SQL?
          <span className="closing-list">
            {plan.dirty.map((d) => (
              <span key={d.id}>
                {d.title} · {profiles.find((p) => p.id === d.db)?.name}
              </span>
            ))}
          </span>
          Use SQL files to save a copy first.
        </>
      ),
      action,
    });
  }
  function disconnect(p) {
    if (tabs.some((t) => t.db === p.id && t.busy))
      return error(
        "A request is running on this connection. Wait for it to finish before disconnecting.",
      );
    modal({
      message:
        "Disconnect from " +
        p.name +
        "? Open tabs for this connection will close and unsaved SQL will be lost." +
        disconnectNote(p.transaction),
      label: "Disconnect",
      action: async () => {
        // Closed on purpose, so leave it closed.
        keep.stop(p.id);
        try {
          await call("close", { db: p.id });
        } catch (e) {
          keep.resume(p.id);
          return error(e.message);
        }
        if (tab?.db === p.id)
          switchTo(tabs.filter((t) => t.db !== p.id).at(-1));
        setTabs((prev) => prev.filter((t) => t.db !== p.id));
        setProfiles((list) =>
          list.map((x) =>
            x.id === p.id
              ? {
                  ...x,
                  retired: false,
                  lost: undefined,
                  recovered: undefined,
                  tables: undefined,
                  transaction: null,
                }
              : x,
          ),
        );
      },
    });
  }
  // Ends the session too, so a live connection can go in one step.
  function removeConnection(p) {
    const owned = tabs.filter((t) => t.db === p.id);
    if (owned.some((t) => t.busy))
      return error(
        "A request is running on this connection. Wait for it to finish before removing it.",
      );
    const live = p.tables || p.retired;
    modal({
      message:
        "Remove the connection " +
        p.name +
        "? " +
        (p.id === "sample"
          ? "Changes to the sample data will be lost."
          : p.path === ":memory:"
            ? "Data held in memory will be lost."
            : "The database will be kept.") +
        (owned.length
          ? " Open tabs for this connection will close and unsaved SQL will be lost."
          : "") +
        disconnectNote(p.transaction),
      label: "Remove",
      action: async () => {
        keep.stop(p.id);
        try {
          // The password store can refuse, so it goes first. Ask it even when
          // no login is on record: saving one may have been interrupted.
          if (p.engine !== "SQLite") await call("forget", { db: p.id });
          if (live) await call("close", { db: p.id });
        } catch (e) {
          return error(e.message);
        }
        if (tab?.db === p.id)
          switchTo(tabs.filter((t) => t.db !== p.id).at(-1));
        setTabs((prev) => prev.filter((t) => t.db !== p.id));
        setProfiles((list) => list.filter((x) => x.id !== p.id));
        sessionLogins.delete(p.id);
        if (p.id === "sample") save(SAMPLE_REMOVED, true);
        else
          save(
            "profiles",
            storedProfiles(saved("profiles", [])).filter((x) => x.id !== p.id),
          );
      },
    });
  }
  async function restoreSample() {
    try {
      const { demo, first } = await openSample();
      setProfiles((list) => [...list.filter((p) => p.id !== demo.id), demo]);
      save(SAMPLE_REMOVED, false);
      // Reconnecting after a crash goes back to the drafts already open.
      const previous = resume(route, tabs, demo.id);
      if (previous) return switchTo(previous);
      setTabs((prev) => [...prev, first]);
      select(first.id);
    } catch (e) {
      error(e.message);
    }
  }
  function choose(p) {
    if (overlay) dismiss();
    if (!p.id) return add();
    if (!p.tables) return p.lost ? recover(p) : reconnect(p);
    check(p);
    const previous = resume(route, tabs, p.id);
    if (previous) switchTo(previous);
    else open(p.id);
  }
  // One click connects with the saved details. The dialog opens only when
  // the connection needs a password or the attempt fails.
  async function reconnect(p) {
    if (opening) return;
    if (p.id === sample.id) return restoreSample();
    // Already on its way. Go there once it is open.
    if (await keep.pending(p.id)) return showOpened(p.id);
    let login;
    try {
      login = loginFor(p);
    } catch (e) {
      return modal({ connect: true, initial: p, failure: e.message });
    }
    if (needsSecret(p, login)) return modal({ connect: true, initial: p });
    setOpening(p.id);
    try {
      await connect(p, login.url, login.secret);
    } catch (e) {
      modal({ connect: true, initial: p, failure: e.message ?? String(e) });
    } finally {
      setOpening(null);
    }
  }
  const { showOpened } = useStableHandlers({
    showOpened(id) {
      const p = profiles.find((p) => p.id === id);
      if (p?.tables) choose(p);
    },
  });
  // Reopens a lost session with the sign-in used earlier in this run or the
  // saved one. It never repeats a statement. The dialog opens only when the
  // server asks for the password again.
  async function recover(p) {
    if (opening || (await keep.pending(p.id))) return;
    const login = loginFor(p);
    if (!sessionLogins.has(p.id) && !p.savedLogin) return reconnect(p);
    setOpening(p.id);
    try {
      await connect(p, login.url, login.secret);
    } catch (e) {
      const failure = e.message ?? String(e);
      if (signInRefused(failure))
        return modal({ connect: true, initial: p, failure });
      setProfiles((list) =>
        list.map((x) =>
          x.id === p.id && x.lost ? { ...x, lost: { ...x.lost, failure } } : x,
        ),
      );
    } finally {
      setOpening(null);
    }
  }
  function travel(next) {
    if (!next) return;
    const target = tabs.find((t) => t.id === next.current);
    if (!target) return;
    navigate(next);
    if (target.table && !target.busy) load(target, target.offset);
  }
  const back = step(route, tabs, -1),
    forward = step(route, tabs, 1);
  function switchTo(t) {
    if (!t || t.id === route.current) return;
    select(t.id);
    if (t.table && !t.busy) load(t, t.offset);
  }
  const showTabs = () => {
    if (tabs.length) modal({ list: true });
  };
  function findTable() {
    const focus = () => {
      const node = document.querySelector('aside [aria-label="Find tables"]');
      node?.focus();
      node?.select();
    };
    if (side) focus();
    else {
      toggle(true);
      requestAnimationFrame(focus);
    }
  }
  function settings(page = "Appearance") {
    if (overlay) dismiss();
    modal({ settings: page });
  }
  const editorActions = useRef(null);
  const actions = {
    palette: () => modal({ palette: true }),
    settings: () => settings(),
    zoomIn: () => configure({ zoom: Math.min(140, prefs.zoom + 10) }),
    zoomOut: () => configure({ zoom: Math.max(80, prefs.zoom - 10) }),
    zoomReset: () => configure({ zoom: 100 }),
    findTable,
    add: () => add(),
    showTabs,
    openTab: () => (profile.tables ? open(profile.id) : choose(profile)),
    closeTab: () => tab && closeTab(tab),
    reopenTab,
    history: () => showHistory(),
    cancel: () => tab?.requestId && cancelQuery(),
  };
  useWorkspaceKeys({
    ...actions,
    keys: prefs.keys,
    overlay,
    dismiss,
    activate: (i) => switchTo(tabs[i]),
    cycle: (step) => switchTo(neighbor(tabs, tab, step)),
  });
  // Commands the palette offers on top of the ones with shortcuts.
  const paletteActions = {
    ...actions,
    run: () => editorActions.current?.run(),
    current: () => editorActions.current?.current(),
    format: () => editorActions.current?.format(),
    outline: () => editorActions.current?.outline(),
    files: () => modal({ files: true }),
    refresh: () => refresh(profile.id),
    switchSchema: () => modal({ schemas: profile.id }),
    back: () => travel(back),
    forward: () => travel(forward),
    sidebar: () => (side ? dismiss() : toggle(true)),
    theme: () => sidebar.toggleTheme(),
  };
  // Why a command cannot run right now, matching the disabled buttons.
  function unavailable() {
    const noQuery = (!tab || tab.table) && "Open a query tab first";
    const offline =
      !profile.tables &&
      (profile.lost
        ? "The connection was lost. Reconnect first"
        : "Not connected");
    const noRun =
      noQuery ||
      (tab.busy && "A request is running") ||
      offline ||
      (!tab.sql.trim() && "The editor is empty");
    return {
      closeTab: tab
        ? tab.busy && "Wait for this request to finish"
        : "No tab is open",
      reopenTab: !closed.length && "No closed tabs",
      showTabs: !tabs.length && "No tab is open",
      run: noRun,
      current: noRun,
      cancel: !tab?.requestId && "No query is running",
      zoomIn: prefs.zoom >= 140 && "Already at the largest size",
      zoomOut: prefs.zoom <= 80 && "Already at the smallest size",
      zoomReset: prefs.zoom === 100 && "Already at 100%",
      files: noQuery,
      format: noQuery,
      outline: noQuery,
      refresh: offline,
      switchSchema:
        offline || (!canSwitch(profile) && "PostgreSQL and MySQL only"),
      back: !back && "No earlier tab",
      forward: !forward && "No later tab",
    };
  }
  function choosePaletteItem({ group, value }) {
    // Find tables moves into the drawer; everything else leaves it.
    if (overlay && value !== "findTable") flushSync(dismiss);
    if (group === "commands") paletteActions[value]();
    else if (group === "tabs") switchTo(tabs.find((t) => t.id === value));
    else if (group === "relations") open(value.db, value.name, value.kind);
    else if (group === "connections")
      choose(profiles.find((p) => p.id === value));
    else openRunAsDraft(value);
  }
  // Opens an earlier run's SQL in a new tab without executing it.
  function openRunAsDraft(item) {
    const source = profiles.find((p) => p.id === item.db);
    if (!compatible(item, source)) return;
    if (!source.tables)
      return modal({ connect: true, initial: source, draft: item });
    modal(null);
    open(item.db, null, null, item.sql);
  }
  const showHistory = () => {
    if (overlay) dismiss();
    modal({ history: true });
  };
  const add = () => modal({ connect: true });
  // Stable identities let the memoized Sidebar skip editor keystrokes.
  const sidebar = useStableHandlers({
    choose,
    lastTitle: (db) => resume(route, tabs, db)?.title,
    settings,
    palette: () => modal({ palette: true }),
    toggleTheme() {
      configure({ theme: theme === "light" ? "dark" : "light" });
    },
    collapse: dismiss,
    add,
    updates: () => modal({ updates: true }),
    history: showHistory,
    open,
    startExport: exports.start,
    refresh,
    disconnect,
    error,
    reconnect: (initial) => modal({ connect: true, initial }),
    switchSchema: (p) => modal({ schemas: p.id }),
    edit: (initial) => modal({ connect: true, initial, editing: true }),
    organize: (p) => modal({ organize: p.id }),
    // The tables below follow the project. A drawer stays open, as the next
    // step is picking a table.
    selectProject(name) {
      projectState.select(name);
      if (!name || profile.project === name) return;
      const recent = [
        ...route.recent.map((id) => tabs.find((t) => t.id === id)),
        ...tabs.toReversed(),
      ]
        .filter(Boolean)
        .map((t) => t.db);
      const p = projectConnection(profiles, name, recent);
      if (!p) return;
      check(p);
      const previous = resume(route, tabs, p.id);
      if (previous) return switchTo(previous);
      const fresh = query(p.id, "");
      setTabs((prev) => [...prev, fresh]);
      select(fresh.id);
    },
    newProject: (move) => modal({ projectName: true, move }),
    moveConnection(id, target) {
      try {
        projectState.move(id, target);
      } catch (e) {
        error(e.message);
      }
    },
    renameProject: (name) => modal({ projectName: true, rename: name }),
    setProjectImage: (name, file) =>
      projectState.setImage(name, file).catch((e) => error(e.message)),
    removeProjectImage: (name) => projectState.removeImage(name),
    reorderProject: (name, before) => projectState.reorder(name, before),
    removeProject: (name) =>
      modal({
        message:
          "Remove the project " +
          name +
          "? Its connections are kept and stay in All connections.",
        label: "Remove",
        action: () => projectState.remove(name),
      }),
    duplicate(p) {
      try {
        const list = duplicateProfile(profiles, p);
        // A copy is about to be changed, so it waits to be opened.
        const copy = list.find((x) => !profiles.some((y) => y.id === x.id));
        keep.stop(copy.id);
        update(list);
      } catch (e) {
        error(e.message);
      }
    },
    remove: removeConnection,
  });
  return (
    <Workspace prefs={prefs} style={style} theme={theme} side={side}>
      {side && (
        <>
          <div className="veil" onClick={dismiss} />
          <Sidebar
            profile={profile}
            available={updateInfo.version}
            profiles={profiles}
            projects={projectState.projects}
            projectImages={projectState.images}
            project={projectState.selected}
            theme={theme === "dimmed" ? "dark" : theme}
            activeDb={profile.id}
            activeTable={tab?.table}
            connecting={connecting}
            {...sidebar}
          />
        </>
      )}
      <main inert={overlay}>
        <WorkspaceTabs
          showTabs={showTabs}
          change={change}
          move={(id, before) => setTabs((prev) => moveTab(prev, id, before))}
          duplicate={(t) => {
            const copy = { ...query(t.db, t.sql), title: t.title + " copy" };
            setTabs((prev) => [...prev, copy]);
            select(copy.id);
          }}
          {...{
            side,
            toggle,
            profiles,
            profile,
            tabs,
            tab,
            open,
            closeTab,
            add,
            reopenTab,
          }}
          canReopen={closed.length > 0}
          switchTo={switchTo}
          lastTitle={sidebar.lastTitle}
          choose={choose}
          linking={connecting}
          back={back && (() => travel(back))}
          forward={forward && (() => travel(forward))}
        />
        {profile.lost && (
          <Lost
            profile={profile}
            busy={connecting.includes(profile.id)}
            reconnect={() => recover(profile)}
            details={() => modal({ connect: true, initial: profile })}
          />
        )}
        {profile.recovered && (
          <Reconnected
            profile={profile}
            dismiss={() => dismissRecovered(profile.id)}
          />
        )}
        {profile.trouble && !profile.tables && !profile.lost && (
          <Trouble
            profile={profile}
            busy={connecting.includes(profile.id)}
            act={() =>
              profile.trouble.kind === "wait"
                ? keep.retry(profile)
                : modal({
                    connect: true,
                    initial: profile,
                    failure: profile.trouble.message,
                  })
            }
            details={() => modal({ connect: true, initial: profile })}
          />
        )}
        <Exports exports={exports} />
        {tab ? (
          <React.Fragment key={tab.id}>
            {!tab.table && (
              <Editor
                actions={editorActions}
                tab={tab}
                profile={profile}
                tables={profile.tables}
                onRun={run}
                onReconnect={() =>
                  profile.id === sample.id
                    ? restoreSample()
                    : profile.lost
                      ? recover(profile)
                      : modal({ connect: true, initial: profile })
                }
                onCancel={cancelQuery}
                onFiles={() => modal({ files: true })}
                onChange={(sql) => change(tab.id, { sql })}
                onHistory={showHistory}
                onError={error}
                onEndTransaction={(commit) => transactions.end(tab.db, commit)}
              />
            )}
            <Grid
              key={
                tab.id +
                "-" +
                (tab.table
                  ? (tab.viewKey ?? "table")
                  : (tab.resultVersion ?? 0))
              }
              tab={tab}
              startExport={exports.start}
              openDraft={(sql) => open(tab.db, null, null, sql)}
              patchResult={(row, column, value) => {
                const index = tab.grid.columns.indexOf(column);
                const rows = tab.grid.rows.map((current) =>
                  current === row
                    ? row.map((v, i) => (i === index ? value : v))
                    : current,
                );
                change(tab.id, {
                  grid: { ...tab.grid, rows },
                  resultEdited: true,
                });
              }}
              engine={profile.engine}
              connection={connectionLabel(profile)}
              lock={writeLock(profile)}
              offline={!!profile.lost}
              onSchema={async (edit) => {
                const updateColumn = (part) =>
                  edit.kind === "rename" && part?.column === edit.from
                    ? { ...part, column: edit.name }
                    : part;
                const browse = tab.browse && {
                  ...tab.browse,
                  filter: updateColumn(tab.browse.filter),
                  sort: updateColumn(tab.browse.sort),
                };
                await refresh(tab.db);
                await load(tab, tab.offset, false, browse);
              }}
              load={(offset, jump, browse) => load(tab, offset, jump, browse)}
              error={error}
            />
          </React.Fragment>
        ) : (
          <div className="empty">
            <EmptyState
              glyph={SquareTerminal}
              title={
                profile.id
                  ? "No tabs open on " + profile.name
                  : "Connect to a database"
              }
              action={
                <>
                  <button
                    className="primary"
                    onClick={() =>
                      profile.tables ? open(profile.id) : choose(profile)
                    }
                  >
                    {profile.id ? "New query" : "New connection"}
                    {profile.id && prefs.keys.openTab && (
                      <kbd>{shortcut(prefs.keys.openTab)}</kbd>
                    )}
                  </button>
                  {profile.id && <button onClick={add}>New connection</button>}
                  {!profiles.some((p) => p.id === "sample") && (
                    <button onClick={restoreSample}>
                      Open sample database
                    </button>
                  )}
                </>
              }
            >
              {profile.id
                ? "Open a table from the sidebar, or start a new query."
                : "SQLite, PostgreSQL and MySQL. Nothing leaves this computer."}
            </EmptyState>
          </div>
        )}
      </main>
      <TextMenu error={error} />
      {dialog?.updates && (
        <Updates
          updateInfo={updateInfo}
          installed={() => publish({})}
          close={() => modal(null)}
        />
      )}
      {dialog?.files && (
        <Files
          tab={tab}
          profile={profile}
          close={() => modal(null)}
          opened={({ name, sql }) => open(tab.db, null, null, sql, name)}
          saved={(title) => change(tab.id, { title, savedSql: tab.sql })}
        />
      )}
      {dialog?.connect && (
        <Connect
          initial={dialog.initial}
          failure={dialog.failure}
          onConnect={connect}
          onSave={dialog.editing ? saveEdit : undefined}
          call={call}
          projects={projectState.projects}
          project={projectState.selected}
          onClose={() => modal(null)}
        />
      )}
      <ProjectModals
        dialog={dialog}
        close={() => modal(null)}
        state={projectState}
        profiles={profiles}
      />
      {dialog?.schemas && (
        <SchemaPicker
          profile={profiles.find((p) => p.id === dialog.schemas)}
          tabs={tabs}
          close={() => modal(null)}
          switched={async (db) => {
            // Table tabs named relations in the previous schema.
            if (tab?.db === db && tab.table) open(db);
            setTabs((prev) => prev.filter((t) => t.db !== db || !t.table));
            await refresh(db);
          }}
        />
      )}
      {dialog?.list && (
        <OpenTabs
          {...{ tabs, tab, profiles, switchTo }}
          close={() => modal(null)}
        />
      )}
      {dialog?.palette && (
        <CommandPalette
          {...{ profile, profiles, tabs, tab, history }}
          recent={route.recent}
          unavailable={unavailable()}
          close={() => modal(null)}
          choose={choosePaletteItem}
        />
      )}
      {dialog?.history && (
        <History
          {...{ history, profiles, tabs, record }}
          close={() => modal(null)}
          jump={(t) => {
            modal(null);
            switchTo(t);
          }}
          draft={openRunAsDraft}
        />
      )}
      {dialog?.message && (
        <Message
          title={dialog.label || "QueryDeck"}
          close={() => {
            modal(null);
            dialog.cancel?.();
          }}
        >
          <p>{dialog.message}</p>
          <footer>
            <button
              onClick={() => {
                modal(null);
                dialog.cancel?.();
              }}
            >
              {dialog.action ? "Cancel" : "Close"}
            </button>
            {dialog.action && (
              <button
                className="primary"
                onClick={() => {
                  modal(null);
                  dialog.action();
                }}
              >
                {dialog.label}
              </button>
            )}
          </footer>
        </Message>
      )}
      {dialog?.settings && (
        <Settings
          initial={dialog.settings}
          engine={profile.engine}
          change={configure}
          close={() => modal(null)}
        />
      )}
    </Workspace>
  );
}
const root = createRoot(document.getElementById("root"));
async function openSample() {
  await call("sample", { db: sample.id });
  const demo = { ...sample, tables: await catalog(sample.id) };
  const result = await execute(sample.id, example, demo);
  return {
    demo,
    first: { ...query(sample.id, example), savedSql: example, ...result },
  };
}
let attempt = 0;
// Try again reads the saved drafts afresh, so work done since launch is kept.
function restart(restore) {
  // A draft save still waiting must not land after the data is set aside.
  flushSaved();
  if (!restore && !setAside(localStorage)) return false;
  finishRestore(localStorage);
  start().catch(stopped);
  return true;
}
function show(content) {
  root.render(
    <Boundary
      key={++attempt}
      area="app"
      onFail={() => beginRestore(localStorage)}
      fallback={({ failure }) => (
        <Stopped failure={failure} restart={restart} />
      )}
    >
      {content}
    </Boundary>,
  );
}
function stopped(error) {
  show(
    <Stopped
      reason={error?.message}
      failure={noteError("app", error)}
      restart={restart}
    />,
  );
}
// Adds connections a script left in the import file. Returns what went
// wrong, if anything did. It never stops the launch.
async function importConnections() {
  const known = storedProfiles(saved("profiles", []));
  try {
    const { data } = await call("import", { db: "import", known });
    if (!data?.length) return null;
    const list = mergeProfiles(known, data);
    if (!save("profiles", list))
      return "The imported connections could not be saved.";
    return null;
  } catch (e) {
    return e.message;
  }
}
async function start() {
  paintStoredTheme();
  if (unfinishedRestore(localStorage))
    return show(<Stopped unfinished restart={restart} />);
  const imported = await importConnections();
  const sampleKept = saved(SAMPLE_REMOVED, false) !== true;
  const session = restoreSession(saved("session", null), [
    ...storedProfiles(saved("profiles", [])).map((p) => p.id),
    ...(sampleKept ? [sample.id] : []),
  ]);
  // Tab ids are counters; new tabs must not reuse a restored one.
  sequence = Math.max(sequence, highestId(session.tabs.map((t) => t.id)));
  const opened =
    saved(SAMPLE_REMOVED, false) === true ? {} : await openSample();
  const notice = keepUnrestored(localStorage, session)
    ? "Some saved work could not be restored. Its SQL is kept in Settings, under About."
    : imported;
  beginRestore(localStorage);
  show(<App {...opened} session={session} notice={notice} />);
}
const UPDATE_CHECK_MS = 6 * 60 * 60 * 1000;
function probeUpdates() {
  call("probeupdate")
    .then(({ data }) => publish({ version: data }))
    .catch((e) => {
      if (!release.version) publish({ error: e.message });
    });
}
watchErrors(window);
start()
  .catch(stopped)
  .then(() => {
    if (window.queryDeckLocalUpdates !== true) return;
    probeUpdates();
    setInterval(probeUpdates, UPDATE_CHECK_MS);
  });
