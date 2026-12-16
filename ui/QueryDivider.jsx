import { workspaceScale } from "./shared";
import React, { useLayoutEffect, useRef, useState } from "react";

import { PanelTopOpen, PanelBottomOpen } from "lucide-react";
import { usePaneDrag } from "./usePaneDrag";
import "./panes.css";

const edge = 44;
const minQuery = 105;
const minResults = 144;
const step = 24;

function bounds(handle) {
  const editor = handle.previousElementSibling;
  const available =
    (handle.parentElement.getBoundingClientRect().bottom -
      editor.getBoundingClientRect().top) /
      workspaceScale(handle) -
    handle.offsetHeight;
  return {
    editor,
    height: editor.offsetHeight,
    previous: editor.style.height,
    available,
    max: Math.max(minQuery, Math.floor(available - minResults)),
  };
}

export default function QueryDivider({ closed, setClosed }) {
  const divider = useRef(null);
  const restoreFocus = useRef(false);
  const [size, setSize] = useState(null);

  useLayoutEffect(() => {
    if (closed) return;
    const handle = divider.current;
    if (restoreFocus.current) handle.focus();
    restoreFocus.current = false;
    const { editor } = bounds(handle);
    const measure = () => {
      const { max } = bounds(handle);
      editor.style.maxHeight = max + "px";
      setSize({ max, height: editor.offsetHeight });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(handle.parentElement);
    observer.observe(editor);
    return () => {
      observer.disconnect();
      editor.style.removeProperty("max-height");
    };
  }, [closed]);

  function resize(height) {
    const { editor, max } = bounds(divider.current);
    editor.style.height = Math.max(minQuery, Math.min(height, max)) + "px";
  }

  const drag = usePaneDrag("clientY", bounds, (start, distance, released) => {
    const next = start.height + distance;
    if (released && (next <= edge || start.available - next <= edge)) {
      start.editor.style.height = start.previous;
      setClosed(next <= edge ? "query" : "results");
    } else {
      resize(next);
    }
  });

  if (closed) {
    const Glyph = closed === "query" ? PanelTopOpen : PanelBottomOpen;
    return (
      <button
        className="restore-pane"
        data-pane={closed}
        autoFocus
        onClick={() => {
          restoreFocus.current = true;
          setClosed(null);
        }}
      >
        <Glyph size={15} />
        Show {closed}
      </button>
    );
  }
  return (
    <div
      ref={divider}
      className="query-divider"
      role="separator"
      aria-label="Resize query and results"
      aria-orientation="horizontal"
      aria-valuemin={minQuery}
      aria-valuemax={size?.max}
      aria-valuenow={size?.height}
      aria-valuetext={size && `Query height ${size.height} pixels`}
      tabIndex={0}
      title="Drag to resize, swipe to the edge to close or double-click to reset"
      onDoubleClick={() =>
        bounds(divider.current).editor.style.removeProperty("height")
      }
      {...drag}
      onKeyDown={(e) => {
        if (e.key === "Home" || e.key === "End") {
          e.preventDefault();
          setClosed(e.key === "Home" ? "query" : "results");
          return;
        }
        const { height } = bounds(e.currentTarget);
        const next = {
          ArrowUp: height - step,
          ArrowDown: height + step,
        }[e.key];
        if (typeof next !== "number") return;
        e.preventDefault();
        resize(next);
      }}
    />
  );
}
