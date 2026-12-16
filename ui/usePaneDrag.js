import { workspaceScale } from "./shared";
import { useRef } from "react";

// Keep capture until release so reversing a swipe can still cancel a close.
export function usePaneDrag(axis, start, move) {
  const drag = useRef(null);
  function update(event, released) {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    if (released) drag.current = null;
    const distance = (event[axis] - current.origin) / current.scale;
    if (distance || current.moved) {
      if (!current.moved)
        drag.current = released ? null : { ...current, moved: true };
      move(current.snapshot, distance, released);
    }
  }
  return {
    onPointerDown(event) {
      if (event.button !== 0 || !event.isPrimary) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = {
        id: event.pointerId,
        origin: event[axis],
        scale: workspaceScale(event.currentTarget),
        snapshot: start(event.currentTarget),
      };
    },
    onPointerMove: (event) => update(event, false),
    onPointerUp: (event) => update(event, true),
    onLostPointerCapture(event) {
      if (event.pointerId === drag.current?.id) drag.current = null;
    },
  };
}
