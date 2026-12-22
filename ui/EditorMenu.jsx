import React from "react";
import {
  Play,
  TextCursorInput,
  Workflow,
  Scissors,
  Copy,
  ClipboardPaste,
  TextSelect,
  AlignLeft,
  MessageSquareCode,
  ListTree,
} from "lucide-react";
import { toggleComment, selectAll } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { flushSync } from "react-dom";
import { ContextMenu } from "./ContextMenu";
import { Preferences, shortcut, mod } from "./Preferences";

// Names dragged from the sidebar carry this type as well as plain text.
export const SQL_NAME = "application/x-querydeck-name";

// Drops a sidebar name at the pointer with a space on either side where it
// would otherwise run into a neighbouring word.
export const nameDrop = EditorView.domEventHandlers({
  drop(event, view) {
    const name = event.dataTransfer?.getData(SQL_NAME);
    if (!name) return false;
    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
    const before = view.state.sliceDoc(Math.max(0, pos - 1), pos);
    const after = view.state.sliceDoc(pos, pos + 1);
    const word = /[\w"`)]/;
    const insert =
      (word.test(before) ? " " : "") + name + (word.test(after) ? " " : "");
    event.preventDefault();
    view.focus();
    view.dispatch({
      changes: { from: pos, insert },
      selection: { anchor: pos + insert.length },
      userEvent: "input.drop",
    });
    return true;
  },
});

// Right-click in the SQL editor. A click outside the current selection moves
// the caret there first, like every text editor, so Run current and Explain
// act on the statement under the pointer.
export function editorMenuTarget(e, editor) {
  e.preventDefault();
  const pos = editor.posAtCoords({ x: e.clientX, y: e.clientY });
  const { main } = editor.state.selection;
  if (pos !== null && (pos < main.from || pos > main.to))
    editor.dispatch({ selection: { anchor: pos } });
  const rect = editor.contentDOM.getBoundingClientRect();
  return { x: e.clientX || rect.left, y: e.clientY || rect.top };
}

export function EditorMenu({
  target,
  editor,
  close,
  run,
  busy,
  prettify,
  outline,
  error,
}) {
  const { keys } = React.useContext(Preferences);
  const { state } = editor;
  const { main } = state.selection;
  const selected = !main.empty;
  const empty = !state.doc.length;
  const act = (fn) => () => {
    flushSync(close);
    fn();
    editor.focus();
  };
  async function clip(cut) {
    const text = state.sliceDoc(main.from, main.to);
    try {
      await navigator.clipboard.writeText(text);
      if (cut)
        editor.dispatch({
          changes: { from: main.from, to: main.to },
          userEvent: "delete.cut",
        });
    } catch {
      error("Could not copy. Clipboard access is unavailable.");
    }
  }
  async function paste() {
    try {
      const text = await navigator.clipboard.readText();
      editor.dispatch(editor.state.replaceSelection(text), {
        userEvent: "input.paste",
        scrollIntoView: true,
      });
    } catch {
      error("Clipboard access is unavailable here. Press " + mod + " V.");
    }
  }
  const hint = (id) => keys[id] && <kbd>{shortcut(keys[id])}</kbd>;
  return (
    <ContextMenu
      target={target}
      name="SQL editor"
      className="cell-menu editor-menu"
      close={() => {
        close();
        editor.focus();
      }}
    >
      <button disabled={busy || empty} onClick={act(() => run("default"))}>
        <Play />
        {selected ? "Run selection" : "Run query"}
        {hint("run")}
      </button>
      <button
        disabled={busy || empty}
        onClick={act(() => run("current", true))}
      >
        <TextCursorInput />
        Run current statement
      </button>
      <button disabled={busy || empty} onClick={act(() => run("plan"))}>
        <Workflow />
        Explain {selected ? "selection" : "statement"}
      </button>
      <hr />
      <button disabled={!selected} onClick={act(() => clip(true))}>
        <Scissors />
        Cut
        <kbd>{mod} X</kbd>
      </button>
      <button disabled={!selected} onClick={act(() => clip(false))}>
        <Copy />
        Copy
        <kbd>{mod} C</kbd>
      </button>
      <button onClick={act(paste)}>
        <ClipboardPaste />
        Paste
        <kbd>{mod} V</kbd>
      </button>
      <button disabled={empty} onClick={act(() => selectAll(editor))}>
        <TextSelect />
        Select all
        <kbd>{mod} A</kbd>
      </button>
      <hr />
      <button onClick={act(() => toggleComment(editor))}>
        <MessageSquareCode />
        Toggle comment
        <kbd>{mod} /</kbd>
      </button>
      <button disabled={empty} onClick={act(prettify)}>
        <AlignLeft />
        Format SQL
      </button>
      <button disabled={empty} onClick={act(outline)}>
        <ListTree />
        SQL outline
      </button>
    </ContextMenu>
  );
}
