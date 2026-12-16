import React, { useLayoutEffect, useRef, useState } from "react";
import { usePaneDrag } from "./usePaneDrag";
import "./panes.css";

const step = 24;
const edge = 64;

export function SideDivider({ side, close }) {
  const handle = useRef(null);
  const [width, setWidth] = useState(0);
  const direction = side === "sidebar" ? 1 : -1;

  useLayoutEffect(() => {
    const pane = handle.current.parentElement;
    const observer = new ResizeObserver(() => setWidth(pane.offsetWidth));
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);

  function resize(pixels) {
    handle.current.parentElement.style.width = Math.max(0, pixels) + "px";
  }

  const drag = usePaneDrag(
    "clientX",
    (node) => node.parentElement.offsetWidth,
    (initial, delta, released) => {
      const next = initial + delta * direction;
      if (released && next <= edge) close();
      else resize(next);
    },
  );

  return (
    <div
      ref={handle}
      className="side-divider"
      role="separator"
      aria-orientation="vertical"
      aria-label={"Resize " + side}
      aria-valuenow={width}
      aria-valuemax={window.innerWidth}
      aria-valuetext={width + " pixels"}
      title="Drag to resize, swipe to the edge to close or double-click to reset"
      tabIndex={0}
      {...drag}
      onDoubleClick={() =>
        handle.current.parentElement.style.removeProperty("width")
      }
      onKeyDown={(e) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "Enter"].includes(e.key))
          return;
        e.preventDefault();
        if (e.key === "Home" || e.key === "Enter") return close();
        resize(width + (e.key === "ArrowLeft" ? -step : step) * direction);
      }}
    />
  );
}
