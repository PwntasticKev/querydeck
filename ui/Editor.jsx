import { showMinimap } from "@replit/codemirror-minimap";
import { Preferences, useHints } from "./Preferences";
import { commandFor } from "./preferences.mjs";
import React, { useLayoutEffect, useRef, useState } from "react";
import { Compartment } from "@codemirror/state";
import { call } from "./ipc";
import { explain, documentStatement } from "./outline.mjs";
import Outline from "./Outline";
import RunOptions from "./RunOptions";
import "./outline.css";
import { reviewReason, columnSource } from "./manual.mjs";
import Review from "./Review";
import { basicSetup } from "codemirror";
import { EditorView } from "@codemirror/view";
import { sql, SQLite, PostgreSQL, MySQL } from "@codemirror/lang-sql";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import { formatSql } from "./format.mjs";
import { Square, ListTree, History, AlignLeft, FolderOpen } from "lucide-react";
import { Icon } from "./shared";
import { schemaExtension } from "./editorSchema.mjs";
import { TransactionState } from "./Transaction";
const colors = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--keyword)" },
  { tag: tags.string, color: "var(--string)" },
  { tag: tags.number, color: "var(--number)" },
  { tag: tags.operator, color: "var(--blue)" },
  { tag: tags.comment, color: "var(--muted)" },
]);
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
function build(tables, engine, db) {
  const dialect = dialects[engine];
  const columns = columnSource(
    dialect,
    tables,
    async (table) => (await call("columns", { db, table })).data.rows,
  );
  return [
    sql({
      dialect,
      schema: Object.fromEntries(tables.map(([name]) => [name, []])),
    }),
    dialect.language.data.of({ autocomplete: columns }),
  ];
}
export function Editor({
  tab,
  profile,
  tables,
  onRun,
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
  const [cursor, follow] = useState(null);
  const [request, review] = useState(null);

  // Cached per catalog array, engine and connection: switching tabs or
  // re-rendering on keystrokes reuses it; a catalog refresh rebuilds it.
  const schema = schemaExtension(tables, profile.engine, tab.db, build);
  const box = useRef(),
    view = useRef();
  useLayoutEffect(() => {
    const previous = tab.editor.current;
    const editor = new EditorView({
      state: previous?.state,
      scrollTo: previous?.scroll,
      parent: box.current,
      doc: tab.sql,
      extensions: [
        basicSetup,
        presentation.of([]),
        metadata.of(schema),
        syntaxHighlighting(colors),
        EditorView.contentAttributes.of({
          "aria-label": "SQL editor",
          spellcheck: "false",
        }),
      ],
      dispatchTransactions(transactions, instance) {
        instance.update(transactions);
        if (transactions.some((tr) => tr.selection || tr.docChanged)) {
          setSelected(!instance.state.selection.main.empty);
          const pos = instance.state.selection.main.from;
          follow((old) => (old === null ? null : pos));
        }
        if (transactions.some((tr) => tr.docChanged))
          onChange(instance.state.doc.toString());
      },
    });
    view.current = editor;
    tab.editor.current = null;
    if (previous?.outline) follow(editor.state.selection.main.from);
    if (!tab.sql && !previous) editor.focus();
    return () => {
      tab.editor.current = {
        state: editor.state,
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
    editor.dispatch({
      selection: { anchor: part.from, head: whole ? part.to : part.from },
      effects: EditorView.scrollIntoView(part.from, { y: "center" }),
    });
    editor.focus();
  }
  function run(mode = "default") {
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
    const reason = reviewReason(text);
    if (!reason) return onRun(text);
    const pending = {
      reason,
      text,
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
  return (
    <>
      <section
        className="editor"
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
          {profile.retired ? (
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
              disabled={tab.busy || !tab.sql.trim()}
            />
          )}
          <Icon label="Format SQL" glyph={AlignLeft} onClick={prettify} />
          <Icon label="SQL files" glyph={FolderOpen} onClick={onFiles} />
          <Icon label="Query history" glyph={History} onClick={onHistory} />
          <Icon
            glyph={ListTree}
            label="SQL outline"
            aria-pressed={cursor !== null}
            onClick={() =>
              follow(
                cursor === null ? view.current.state.selection.main.from : null,
              )
            }
          />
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
        </div>
        <div className="editor-body">
          <div ref={box} {...codeProps(options)} />
          {cursor !== null && (
            <Outline
              sql={view.current.state.doc.toString()}
              engine={profile.engine}
              cursor={cursor}
              jump={jump}
              close={() => {
                follow(null);
                view.current.focus();
              }}
            />
          )}
        </div>
      </section>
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
