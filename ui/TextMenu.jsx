import React, { useEffect, useState } from "react";
import {
  Scissors,
  Copy,
  ClipboardPaste,
  TextSelect,
  Eraser,
} from "lucide-react";
import { flushSync } from "react-dom";
import { ContextMenu } from "./ContextMenu";
import { mod } from "./Preferences";

const textTypes = new Set([
  "",
  "text",
  "search",
  "url",
  "email",
  "number",
  "tel",
  "password",
]);

// The app replaces the WebView's own menu, so text boxes get their own:
// cut, copy and paste go through the field like typing does, which keeps
// undo and React's change events working.
function editableField(node) {
  const field = node?.closest?.("input, textarea");
  if (!field || field.disabled || field.closest(".cm-editor")) return null;
  if (field.tagName === "INPUT" && !textTypes.has(field.type)) return null;
  return field;
}

export function TextMenu({ error }) {
  const [menu, setMenu] = useState(null);
  useEffect(() => {
    function open(e) {
      const field = editableField(e.target);
      if (!field) return;
      setMenu({
        x: e.clientX,
        y: e.clientY,
        field,
        start: field.selectionStart ?? 0,
        end: field.selectionEnd ?? 0,
      });
    }
    function key(e) {
      if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) return;
      const field = editableField(e.target);
      if (!field) return;
      e.preventDefault();
      const r = field.getBoundingClientRect();
      setMenu({
        x: r.left + 8,
        y: r.bottom,
        field,
        start: field.selectionStart ?? 0,
        end: field.selectionEnd ?? 0,
      });
    }
    document.addEventListener("contextmenu", open);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("contextmenu", open);
      document.removeEventListener("keydown", key);
    };
  }, []);
  if (!menu) return null;
  const { field, start, end } = menu;
  const locked = field.readOnly;
  const secret = field.type === "password";
  const picked = end > start;
  const has = field.value.length > 0;
  function restore() {
    field.focus();
    try {
      field.setSelectionRange(start, end);
    } catch {
      // Number and email inputs have no text selection.
    }
  }
  // The menu is modal, so it closes first or the field stays inert.
  const act = (fn) => async () => {
    flushSync(() => setMenu(null));
    restore();
    try {
      await fn();
    } catch {
      error(
        "Clipboard access is unavailable here. Use " +
          mod +
          " C and " +
          mod +
          " V.",
      );
    }
  };
  const text = () => field.value.slice(start, end);
  return (
    <ContextMenu
      target={menu}
      name="Text"
      className="cell-menu text-menu"
      close={() => {
        setMenu(null);
        restore();
      }}
    >
      <button
        disabled={locked || secret || !picked}
        onClick={act(async () => {
          await navigator.clipboard.writeText(text());
          document.execCommand("delete");
        })}
      >
        <Scissors />
        Cut
        <kbd>{mod} X</kbd>
      </button>
      <button
        disabled={secret || !picked}
        onClick={act(() => navigator.clipboard.writeText(text()))}
      >
        <Copy />
        Copy
        <kbd>{mod} C</kbd>
      </button>
      <button
        disabled={locked}
        onClick={act(async () => {
          const pasted = await navigator.clipboard.readText();
          document.execCommand("insertText", false, pasted);
        })}
      >
        <ClipboardPaste />
        Paste
        <kbd>{mod} V</kbd>
      </button>
      <hr />
      <button disabled={!has} onClick={act(() => field.select())}>
        <TextSelect />
        Select all
        <kbd>{mod} A</kbd>
      </button>
      <button
        disabled={locked || !has}
        onClick={act(() => {
          field.select();
          document.execCommand("delete");
        })}
      >
        <Eraser />
        Clear
      </button>
    </ContextMenu>
  );
}
