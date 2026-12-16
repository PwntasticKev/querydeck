import React, { useRef, useState, useLayoutEffect } from "react";
import {
  ChevronDown,
  Play,
  TextCursorInput,
  ScrollText,
  Workflow,
} from "lucide-react";
import { Preferences, shortcut } from "./Preferences";
export default function RunOptions({ run, busy, disabled, selected }) {
  const { keys } = React.useContext(Preferences);
  const [anchor, show] = useState(null);
  const shown = Boolean(anchor);
  function toggle() {
    const { left, bottom } = box.current.getBoundingClientRect();
    show(shown ? null : { left, top: bottom + 5 });
  }
  const box = useRef();
  useLayoutEffect(() => {
    if (!shown) return;
    const outside = (e) => {
      if (!box.current?.contains(e.target)) show(null);
    };
    const resize = () => show(null);
    window.addEventListener("resize", resize);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      window.removeEventListener("resize", resize);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [shown]);
  function choose(mode) {
    show(null);
    run(mode);
  }
  return (
    <div
      ref={box}
      className="run-options"
      onKeyDown={(e) => {
        if (e.key === "Escape" && shown) {
          show(null);
          box.current.querySelector("[aria-expanded]").focus();
        }
      }}
    >
      <button
        className="primary"
        disabled={disabled}
        onClick={() => choose("default")}
        title={selected ? "Run selected SQL" : "Run entire editor"}
      >
        <Play size={13} fill="currentColor" />
        {busy ? "Running…" : selected ? "Run selection" : "Run query"}
        {keys.run && <kbd>{shortcut(keys.run)}</kbd>}
      </button>
      <button
        className="primary"
        disabled={disabled}
        aria-label="Run options"
        aria-expanded={shown}
        title="Run options"
        onClick={toggle}
      >
        <ChevronDown size={14} />
      </button>
      {shown && (
        <div className="run-menu" style={anchor}>
          <button
            aria-label="Run current statement"
            onClick={() => choose("current")}
          >
            <TextCursorInput size={15} />
            Run current statement
            {keys.current && <kbd>{shortcut(keys.current)}</kbd>}
          </button>
          <button onClick={() => choose("all")}>
            <ScrollText size={15} />
            Run entire script
          </button>
          <button
            onClick={() => choose("plan")}
            title="Explain selected SQL or the statement at the cursor"
          >
            <Workflow size={15} />
            Explain plan
          </button>
        </div>
      )}
    </div>
  );
}
