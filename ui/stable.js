import { useLayoutEffect, useRef, useState } from "react";

// Returns an object whose functions keep the same identity for the life of
// the component but always call the latest handler passed in. This lets
// memoized children (the sidebar tree) skip re-rendering on unrelated state
// changes, such as editor keystrokes, without ever calling a stale closure.
// Publish only committed handlers so an abandoned render can't change a click.
export function useStableHandlers(handlers) {
  const latest = useRef(handlers);
  useLayoutEffect(() => {
    latest.current = handlers;
  }, [handlers]);
  const [stable] = useState(() =>
    Object.freeze(
      Object.fromEntries(
        Object.keys(handlers).map((key) => [
          key,
          (...args) => latest.current[key](...args),
        ]),
      ),
    ),
  );
  return stable;
}
