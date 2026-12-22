import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";
import { Check, X, Undo2 } from "lucide-react";
import { call } from "./ipc";

function focusCell(node, step = 0) {
  const all = Array.from(node.body.querySelectorAll("[data-editable]") ?? []);
  const position = node.position;
  const next = all[position + step] ?? all[position];
  if (next?.isConnected) next.focus();
}

function draftValue(draft) {
  return draft.empty ? null : draft.text;
}
function isDirty(draft) {
  return draftValue(draft) !== draft.old;
}

export function useCellEditor({ tab, load, patchResult }) {
  const [draft, set] = useState(null);
  // The last edit Escape threw away, kept briefly so it can be restored.
  const [discarded, setDiscarded] = useState(null);
  useEffect(() => {
    if (!discarded) return;
    const timer = setTimeout(() => setDiscarded(null), 8000);
    return () => clearTimeout(timer);
  }, [discarded]);
  const value = draft ? draftValue(draft) : undefined;
  const dirty = !!draft && isDirty(draft);
  const update = (change) =>
    set((prev) => prev && { ...prev, ...change, error: change.error ?? "" });
  // Stable across renders so memoized grid rows skip work while typing.
  // Reads the latest draft through the updater instead of a closure.
  const begin = useCallback((node, row, column, old, keys) => {
    setDiscarded(null);
    const body = node.closest("tbody");
    const position = Array.from(
      body.querySelectorAll("[data-editable]"),
    ).indexOf(node);
    set((prev) =>
      prev && (prev.busy || isDirty(prev))
        ? prev
        : {
            node: { body, position },
            row,
            column,
            old,
            keys,
            text: old ?? "",
            empty: old === null,
          },
    );
  }, []);
  function cancel(step = 0) {
    if (!draft || draft.busy) return;
    if (isDirty(draft)) setDiscarded({ ...draft, error: "" });
    set(null);
    requestAnimationFrame(() => focusCell(draft.node, step));
  }
  function restore() {
    if (!discarded || draft) return;
    set(discarded);
    setDiscarded(null);
  }
  useLayoutEffect(() => {
    if (!draft) return;
    function guard(e) {
      if (e.target.closest(".cell-input,.cell-tools")) return;
      if (!dirty && !draft.busy) {
        if (e.type === "click") set(null);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (!draft.busy) update({ error: "Save or cancel this edit first." });
    }
    function keys(e) {
      if (e.isComposing) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancel();
        return;
      }
      if (
        (dirty || draft.busy) &&
        !e.target.closest?.(".cell-input,.cell-tools")
      ) {
        e.preventDefault();
        e.stopPropagation();
        draft.node.body.querySelector(".cell-input")?.focus();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        save();
      }
    }
    document.addEventListener("pointerdown", guard, true);
    document.addEventListener("auxclick", guard, true);
    document.addEventListener("contextmenu", guard, true);
    document.addEventListener("click", guard, true);
    document.addEventListener("keydown", keys, true);
    return () => {
      document.removeEventListener("pointerdown", guard, true);
      document.removeEventListener("auxclick", guard, true);
      document.removeEventListener("contextmenu", guard, true);
      document.removeEventListener("click", guard, true);
      document.removeEventListener("keydown", keys, true);
    };
  }, [draft]);
  async function save(step = 0) {
    if (!draft || draft.busy) return;
    if (!dirty) return cancel(step);
    const { keys, column, old, row, node } = draft;
    update({ busy: true });
    try {
      await call("edit", {
        db: tab.db,
        table: tab.table ?? tab.source,
        target: tab.grid.target,
        keys,
        column,
        old,
        value,
      });
      if (tab.table) await load(tab.offset);
      else patchResult(row, column, value);
      set(null);
      requestAnimationFrame(() => focusCell(node, step));
    } catch (e) {
      update({ busy: false, error: e.message });
    }
  }
  return { draft, begin, save, cancel, update, dirty, discarded, restore };
}

function selectText(el) {
  if (el) {
    el.focus();
    el.select();
  }
}
export function Inline({ editor }) {
  const { draft: d, save, cancel, update } = editor;
  return (
    <td className="editing" data-editable="" tabIndex={-1}>
      <textarea
        className="cell-input"
        rows={1}
        ref={selectText}
        aria-label={"Edit " + d.column}
        value={d.empty ? "" : d.text}
        placeholder={d.empty ? "null" : ""}
        disabled={d.busy}
        onChange={(e) => update({ text: e.target.value, empty: false })}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Tab") {
            e.preventDefault();
            save(e.shiftKey ? -1 : 1);
          }
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            save();
          }
          if (e.key === "Escape") {
            e.preventDefault();
            cancel();
          }
        }}
      />
    </td>
  );
}
// Offers the edit Escape just discarded back, while its row is still shown.
export function Discarded({ editor, rows }) {
  const d = editor.discarded;
  if (!d || editor.draft || !rows.includes(d.row)) return null;
  return (
    <div className="copy-notice discarded" role="status">
      Discarded the edit to {d.column}
      <button onClick={editor.restore}>
        <Undo2 size={14} />
        Restore
      </button>
    </div>
  );
}

export function EditTools({ editor, connection, grid }) {
  const { draft: d, dirty, update, save, cancel } = editor;
  const label = [
    connection,
    grid.target,
    d.column,
    d.keys.map(([k, v]) => k + " = " + v).join(", "),
  ].join(" · ");
  return (
    <div className="cell-tools">
      <div className="edit-details" title={label}>
        <span>{label}</span>
        {d.error ? (
          <span role="alert">{d.error}</span>
        ) : (
          <small>Enter saves one row · Esc cancels</small>
        )}
      </div>
      <label>
        <input
          type="checkbox"
          checked={d.empty}
          disabled={d.busy}
          onChange={(e) => update({ empty: e.target.checked })}
        />
        Null
      </label>
      <button
        disabled={d.busy}
        onClick={() => cancel()}
        aria-label="Cancel edit"
      >
        <X size={15} />
        <span className="wide">Cancel</span>
      </button>
      <button
        className="primary"
        disabled={d.busy || !dirty}
        onClick={() => save()}
        aria-label="Save change"
      >
        <Check size={15} />
        {d.busy ? "Saving…" : "Save"}
      </button>
    </div>
  );
}
