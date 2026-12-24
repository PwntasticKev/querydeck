import { showMinimap } from "@replit/codemirror-minimap";
import { Preferences, useHints } from "./Preferences";
import { commandFor } from "./preferences.mjs";
import React, {
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import QueryDivider from "./QueryDivider";
import { Compartment, Prec, StateEffect, StateField } from "@codemirror/state";
import { call } from "./ipc";
import { explain, documentStatement } from "./outline.mjs";
import Outline from "./Outline";
import RunOptions from "./RunOptions";
import "./outline.css";
import { reviewReason } from "./manual.mjs";
import { completionExtension, finishWord } from "./completionSource.mjs";
import { visibleState } from "./transaction.mjs";
import Review from "./Review";
import { dangers } from "./danger.mjs";
import { isProduction } from "./safety.mjs";
import { ConnectionTags } from "./ConnectionTags";
import { basicSetup } from "codemirror";
import { Decoration, EditorView, keymap } from "@codemirror/view";
import { sql, SQLite, PostgreSQL, MySQL } from "@codemirror/lang-sql";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { formatSql } from "./format.mjs";
import { Square, ListTree, History, AlignLeft, FolderOpen } from "lucide-react";
import { Icon } from "./shared";
import { schemaExtension } from "./editorSchema.mjs";
import { TransactionState } from "./Transaction";
import { EditorMenu, editorMenuTarget, nameDrop } from "./EditorMenu";
const colors = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--keyword)" },
  { tag: tags.string, color: "var(--string)" },
  { tag: tags.number, color: "var(--number)" },
  { tag: tags.operator, color: "var(--blue)" },
  { tag: tags.comment, color: "var(--muted)" },
]);
// A clause jump is visual only. A real SQL selection changes what Run executes.
const showSection = StateEffect.define();
const sectionHighlight = StateField.define({
  create: () => Decoration.none,
  update(value, transaction) {
    const effect = transaction.effects.find((effect) => effect.is(showSection));
    if (effect) {
      const { from, to } = effect.value;
      const end =
        from + transaction.newDoc.sliceString(from, to).trimEnd().length;
      return Decoration.set([
        Decoration.mark({ class: "cm-outline-section" }).range(from, end),
      ]);
    }
    return transaction.docChanged || transaction.selection
      ? Decoration.none
      : value;
  },
  provide: (field) => Prec.lowest(EditorView.decorations.from(field)),
});
// Compartments are scoped to each EditorState. The view and its React
// callbacks are disposable, while undo history and selections belong to a tab.
const presentation = new Compartment();
const minimap = showMinimap.of({
  create: () => ({ dom: document.createElement("div") }),
  displayText: "blocks",
  showOverlay: "always",
});
function displayOptions(options) {
  return [
    options.wrap ? EditorView.lineWrapping : [],
    options.minimap ? minimap : [],
  ];
}
function useDisplay(view, options) {
  useLayoutEffect(() => {
    const editor = view.current;
    editor.dispatch({
      effects: presentation.reconfigure(displayOptions(options)),
    });
    editor.requestMeasure();
  }, [options]);
}
function codeProps(options) {
  return {
    className: "code sql-code",
    "data-palette": options.palette,
    "data-numbers": options.numbers,
    "data-fold": options.folding,
    "data-highlight": options.highlight,
    style: {
      "--sql-font": options.font.trim()
        ? JSON.stringify(options.font.trim()) + ", var(--mono)"
        : "var(--mono)",
      "--sql-size": options.size + "px",
      "--sql-leading": options.leading,
    },
  };
}
export function Preview({ options }) {
  const box = useRef(),
    view = useRef();
  useLayoutEffect(() => {
    const doc = formatSql(
      "select city, count(*) as orders, sum(total) as revenue from orders where status = 'shipped' and total > 25 group by city order by revenue desc limit 20;",
      "SQLite",
      options.keywordCase,
    );
    const editor = (view.current = new EditorView({
      parent: box.current,
      doc: "-- Sales by city\n" + doc,
      extensions: [
        basicSetup,
        sql({ dialect: SQLite }),
        syntaxHighlighting(colors),
        presentation.of([]),
        EditorView.editable.of(false),
      ],
    }));
    return () => editor.destroy();
  }, [options.keywordCase]);
  useDisplay(view, options);
  return <div ref={box} {...codeProps(options)} />;
}
const metadata = new Compartment();
const dialects = { SQLite, PostgreSQL, MySQL };
// What the session of each mounted editor is doing, for completion.
const sessions = new WeakMap();
// The catalog each connection has now. None once its session has ended.
const catalogs = new Map();
// A details query can fail on older servers, and PostgreSQL would then abort
// the user's open transaction. Leave the session alone while one may be open.
function canReadKeys(view) {
  const { engine, transaction, busy } = sessions.get(view)?.current ?? {};
  return engine !== "PostgreSQL" || !(busy || visibleState(transaction));
}
function build(tables, engine, db) {
  return completionExtension({
    dialect: dialects[engine],
    engine,
    tables,
    canReadKeys,
    async request(op, args) {
      // Typing must not send lookups into a session that is gone.
      if (catalogs.get(db) !== tables) throw new Error("Not connected.");
      return (await call(op, { db, ...args })).data;
    },
  });
}
export function Editor({
  actions,
  tab,
  profile,
  tables,
  onRun: execute,
  onCancel,
  onReconnect,
  onChange,
  onHistory,
  onFiles,
  onError,
  onEndTransaction,
}) {
  const { editor: options, keys } = React.useContext(Preferences);
  const hint = useHints();
  const [selected, setSelected] = useState(
    () => tab.editor.current?.state.selection.main.empty === false,
  );
  const [initialHeight] = useState(() => tab.editor.current?.height);
  const [closed, setClosed] = useState(() => tab.editor.current?.closed);
  function onRun(text, plan) {
    setClosed(null);
    return execute(text, plan);
  }
  const [cursor, follow] = useState(null);
  const [request, review] = useState(null);
  const [menu, setMenu] = useState(null);

  // Cached per catalog array, engine and connection: switching tabs or
  // re-rendering on keystrokes reuses it; a catalog refresh rebuilds it.
  const schema = schemaExtension(tables, profile.engine, tab.db, build);
  catalogs.set(tab.db, tables);
  const box = useRef(),
    view = useRef();
  const session = useRef();
  session.current = {
    engine: profile.engine,
    transaction: profile.transaction,
    busy: tab.busy,
  };
  useLayoutEffect(() => {
    const previous = tab.editor.current;
    const editor = new EditorView({
      state: previous?.state,
      scrollTo: previous?.scroll,
      parent: box.current,
      doc: tab.sql,
      extensions: [
        Prec.highest(keymap.of([{ key: "Enter", run: finishWord }])),
        basicSetup,
        sectionHighlight,
        nameDrop,
        presentation.of([]),
        metadata.of(schema),
        syntaxHighlighting(colors),
        EditorView.contentAttributes.of({
          "aria-label": "SQL editor",
          spellcheck: "false",
        }),
      ],
      dispatchTransactions(transactions, instance) {
        try {
          instance.update(transactions);
        } finally {
          // Even when drawing fails, the draft keeps the text just typed.
          if (transactions.some((tr) => tr.docChanged))
            onChange(instance.state.doc.toString());
        }
        if (transactions.some((tr) => tr.selection || tr.docChanged)) {
          setSelected(!instance.state.selection.main.empty);
          const pos = instance.state.selection.main;
          follow((old) => (old === null ? null : pos));
        }
      },
    });
    view.current = editor;
    sessions.set(editor, session);
    tab.editor.current = null;
    if (previous?.outline) follow(editor.state.selection.main);
    // Switching tabs destroys the old editor, which drops focus to the page.
    // Pick it up here so typing carries on in the tab just opened.
    if ((!tab.sql && !previous) || document.activeElement === document.body)
      editor.focus();
    return () => {
      tab.editor.current = {
        state: editor.state,
        height: box.current.closest(".editor").style.height,
        closed: box.current.closest(".editor").dataset.closed,
        scroll: editor.scrollSnapshot(),
        outline: !!box.current?.parentElement?.querySelector(".outline"),
      };
      editor.destroy();
    };
  }, []);
  useLayoutEffect(() => {
    const editor = view.current;
    if (metadata.get(editor.state) !== schema)
      editor.dispatch({ effects: metadata.reconfigure(schema) });
  }, [schema, metadata]);
  useDisplay(view, options);
  function jump(part, whole) {
    const editor = view.current;
    if (window.matchMedia("(max-width: 740px)").matches) follow(null);
    // At a shared semicolon boundary Run current prefers the preceding statement.
    const adjacent =
      part.from > 0 && editor.state.sliceDoc(part.from - 1, part.from) === ";";
    const anchor = !whole && adjacent ? part.from + 1 : part.from;
    editor.dispatch({
      selection: { anchor, head: whole ? part.to : anchor },
      effects: [
        showSection.of(part),
        EditorView.scrollIntoView(part.from, { y: "center" }),
      ],
    });
    editor.focus();
  }
  // `reviewed` asks Run current to show the write review like other runs.
  function run(mode = "default", reviewed = false) {
    if (tab.busy || request) return;
    if (profile.retired) return onReconnect();
    const { state } = view.current;
    const selection = state.selection.main;
    const selected = !selection.empty && mode !== "all" && mode !== "current";
    const current = mode === "current" || (mode === "plan" && !selected);
    if (current && state.selection.ranges.length !== 1)
      return onError("Use one cursor to run the current statement.");
    let text;
    try {
      text = selected
        ? state.sliceDoc(selection.from, selection.to)
        : current
          ? documentStatement(
              state.doc,
              profile.engine,
              selection.from,
              selection.to,
            )
          : state.doc.toString();
      if (mode === "plan") return onRun(explain(text, profile.engine), true);
    } catch (error) {
      return onError(error.message);
    }
    if (!text.trim()) return;
    // Run current is a deliberate, single-statement chord: skip the review.
    // Not on production, where a caret one line off can reach live data.
    const production = isProduction(profile);
    const direct = mode === "current" && !reviewed && !production;
    const reason = direct ? null : reviewReason(text);
    if (!reason) return onRun(text);
    const pending = {
      reason,
      text,
      dangers: production ? dangers(text, profile.engine) : [],
      label: current
        ? "Current statement"
        : selected
          ? "Selected SQL"
          : "Entire editor",
    };
    review(pending);
    call("scope", { db: tab.db })
      .then(({ data }) => {
        review((current) =>
          current === pending ? { ...pending, scope: data } : current,
        );
      })
      .catch(() => {
        review((current) =>
          current === pending
            ? {
                ...pending,
                scope:
                  "Unable to verify session context. Check the transaction and target before continuing.",
              }
            : current,
        );
      });
  }
  function prettify() {
    const editor = view.current,
      doc = editor.state.doc;
    try {
      editor.dispatch({
        changes: {
          from: 0,
          to: doc.length,
          insert: formatSql(
            doc.toString(),
            profile.engine,
            options.keywordCase,
          ),
        },
      });
    } catch (e) {
      onError(e.message);
    }
  }
  // The command palette uses these buttons' handlers. Both runs go through
  // the write review.
  useImperativeHandle(actions, () => ({
    run: () => run(),
    current: () => run("current", true),
    format: prettify,
    outline: () => follow(view.current.state.selection.main),
  }));
  return (
    <>
      <section
        className="editor"
        data-closed={closed}
        style={{ height: initialHeight }}
        onKeyDownCapture={(e) => {
          const id = commandFor(keys, e);
          if (
            box.current?.contains(e.target) &&
            !e.nativeEvent.isComposing &&
            (id === "run" || id === "current")
          ) {
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat) run(id === "current" ? "current" : "default");
          }
        }}
      >
        <div className="tools">
          {profile.retired && !profile.lost ? (
            <button className="primary" onClick={onReconnect}>
              Reconnect
            </button>
          ) : tab.busy && tab.requestId ? (
            <button
              className="danger"
              title={
                profile.engine === "SQLite"
                  ? "Interrupt this query" +
                    hint("cancel") +
                    ". Earlier writes can persist and interrupted writes can roll back a transaction."
                  : "Request cancellation on this session" +
                    hint("cancel") +
                    ". Writes may have committed. Check transaction state."
              }
              disabled={tab.cancelling}
              onClick={onCancel}
            >
              <Square size={13} />
              {tab.cancelling ? "Cancelling…" : "Cancel query"}
            </button>
          ) : (
            <RunOptions
              selected={selected}
              run={run}
              busy={tab.busy}
              disabled={tab.busy || !tab.sql.trim() || !!profile.lost}
            />
          )}
          <div className="tool-group" role="group" aria-label="Editor tools">
            <Icon label="Format SQL" glyph={AlignLeft} onClick={prettify} />
            <Icon
              label="SQL outline"
              glyph={ListTree}
              aria-pressed={cursor !== null}
              onClick={() =>
                follow(
                  cursor === null ? view.current.state.selection.main : null,
                )
              }
            />
          </div>
          <div className="tool-group" role="group" aria-label="Query sources">
            <Icon label="SQL files" glyph={FolderOpen} onClick={onFiles} />
            <Icon label="Query history" glyph={History} onClick={onHistory} />
          </div>
          <div className="spacer" />
          {!profile.retired && (
            <TransactionState
              state={profile.transaction}
              busy={tab.busy}
              onEnd={onEndTransaction}
            />
          )}
          <span className="target">
            <i className={profile.retired ? "dot off" : "dot"} />
            <span className="wide">{profile.engine}</span>
            <span className="narrow">{profile.name}</span>
          </span>
          <ConnectionTags profile={profile} />
        </div>
        <div className="editor-body">
          <div
            ref={box}
            {...codeProps(options)}
            onContextMenu={(e) => setMenu(editorMenuTarget(e, view.current))}
            onKeyDown={(e) => {
              if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
                const editor = view.current;
                const at = editor.coordsAtPos(editor.state.selection.main.head);
                e.preventDefault();
                setMenu({ x: at?.left ?? 0, y: at?.bottom ?? 0 });
              }
            }}
          />
          {cursor !== null && (
            <Outline
              sql={view.current.state.doc.toString()}
              engine={profile.engine}
              cursor={cursor}
              jump={jump}
              run={run}
              busy={tab.busy}
              close={() => {
                follow(null);
                view.current.focus();
              }}
            />
          )}
        </div>
      </section>
      <QueryDivider closed={closed} setClosed={setClosed} />
      {menu && (
        <EditorMenu
          target={menu}
          editor={view.current}
          close={() => setMenu(null)}
          run={run}
          busy={tab.busy}
          prettify={prettify}
          outline={() => follow(view.current.state.selection.main)}
          error={onError}
        />
      )}
      {request && (
        <Review
          request={request}
          profile={profile}
          close={() => review(null)}
          confirm={(text) => {
            review(null);
            onRun(text);
          }}
        />
      )}
    </>
  );
}
