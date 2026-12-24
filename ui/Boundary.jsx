import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { TriangleAlert } from "lucide-react";
import { version } from "../package.json";
import { windows } from "./engines.mjs";
import {
  areas,
  describeError,
  noteError,
  report,
  webEngine,
} from "./diagnostics.mjs";
import { EmptyState, restoreFocus, titleBarPress } from "./shared";
import "./failure.css";

export const system = () => ({
  version,
  os: windows ? "Windows" : "macOS",
  web: webEngine(navigator.userAgent),
});

// Only a class can catch an error thrown while rendering. The rest of the
// window keeps working while `fallback` stands in for the failed part.
export class Boundary extends React.Component {
  state = { failure: null };
  static getDerivedStateFromError(error) {
    return { failure: { at: Date.now(), ...describeError(error) } };
  }
  componentDidCatch(error) {
    noteError(this.props.area, error);
    this.props.onFail?.();
  }
  retry = () => this.setState({ failure: null });
  render() {
    const { area, children, fallback } = this.props;
    const { failure } = this.state;
    return failure
      ? fallback({
          failure: { ...failure, area: areas[area] },
          retry: this.retry,
        })
      : children;
  }
}

export function CopyButton({ text, children }) {
  const [state, set] = useState("");
  useEffect(() => {
    if (!state) return;
    const timer = setTimeout(() => set(""), 1500);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text());
          set("Copied");
        } catch {
          set("Could not copy");
        }
      }}
    >
      <span aria-live="polite">{state || children}</span>
    </button>
  );
}
export function CopyDetails({ failure }) {
  return (
    <CopyButton text={() => report(system(), [failure])}>
      Copy details
    </CopyButton>
  );
}

const titles = {
  sidebar: "The sidebar stopped working",
  tabs: "The tab bar stopped working",
  editor: "The SQL editor stopped working",
  results: "The results could not be shown",
  dialog: "This window stopped working",
};
const notes = {
  sidebar: "Your tabs and connections are still open.",
  tabs: "Your tabs are still open.",
  editor: "Your SQL is safe, and this tab stays open.",
  results: "Your SQL and connection are not affected.",
  dialog: "The rest of QueryDeck is still working.",
};

function Failed({ area, failure, retry, children }) {
  return (
    <EmptyState
      glyph={TriangleAlert}
      title={titles[area]}
      action={
        <>
          <button type="button" className="primary" onClick={retry}>
            Try again
          </button>
          {children}
          <CopyDetails failure={failure} />
        </>
      }
    >
      {notes[area]}
    </EmptyState>
  );
}

// Deliberately not the shared Modal, which may be the part that failed.
function FailedDialog({ close, ...rest }) {
  const ref = useRef();
  useLayoutEffect(() => {
    const opener = document.activeElement;
    try {
      ref.current.showModal();
    } catch {
      ref.current.setAttribute("open", "");
    }
    return () => restoreFocus(opener);
  }, []);
  // Forget the failure too, so the next dialog starts fresh.
  const dismiss = () => {
    close?.();
    rest.retry();
  };
  return (
    <dialog
      ref={ref}
      aria-label={titles.dialog}
      className="failed"
      onCancel={(e) => {
        e.preventDefault();
        dismiss();
      }}
    >
      <Failed area="dialog" {...rest}>
        <button type="button" onClick={dismiss}>
          Close
        </button>
      </Failed>
    </dialog>
  );
}

const frames = {
  sidebar: ({ props, ...rest }) => (
    <aside className="failed">
      <Failed {...rest} />
    </aside>
  ),
  tabs: ({ failure, retry }) => (
    <header className="tabs failed" onMouseDown={titleBarPress}>
      <span role="status">{titles.tabs}.</span>
      <button type="button" className="primary" onClick={retry}>
        Try again
      </button>
      <CopyDetails failure={failure} />
    </header>
  ),
  editor: ({ props: { tab }, retry, ...rest }) => (
    <section className="editor failed">
      <Failed
        {...rest}
        retry={() => {
          // Rebuild from the SQL text in case the kept editor state is bad.
          tab.editor.current = null;
          retry();
        }}
      >
        <CopyButton text={() => tab.sql}>Copy SQL</CopyButton>
      </Failed>
    </section>
  ),
  results: ({ props, ...rest }) => (
    <section className="grid failed">
      <Failed {...rest} />
    </section>
  ),
  dialog: ({ props, ...rest }) => (
    <FailedDialog close={props.close ?? props.onClose} {...rest} />
  ),
};

// Wraps a component so an error inside it cannot take down the window.
export function contained(Component, area) {
  const Frame = frames[area];
  return function Contained(props) {
    return (
      <Boundary
        area={area}
        fallback={(state) => <Frame area={area} props={props} {...state} />}
      >
        <Component {...props} />
      </Boundary>
    );
  };
}

// The whole window, without anything from the app that may have failed.
export function Stopped({ unfinished, reason, failure, restart }) {
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const theme = document.documentElement.className;
  const go = (restore) => {
    setBusy(true);
    if (restart(restore)) return;
    setBusy(false);
    fail("Storage is full, so the saved tabs were left as they are.");
  };
  return (
    <div
      className={
        "app stopped " +
        (windows ? "windows " : "") +
        (theme === "dimmed" ? "dark dimmed" : theme)
      }
    >
      <main>
        <header className="tabs" onMouseDown={titleBarPress} />
        <EmptyState
          glyph={TriangleAlert}
          title={
            unfinished
              ? "QueryDeck did not finish opening last time"
              : reason
                ? "QueryDeck could not start"
                : "QueryDeck ran into a problem"
          }
          action={
            <>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => go(true)}
              >
                {unfinished ? "Restore my tabs" : "Try again"}
              </button>
              <button type="button" disabled={busy} onClick={() => go(false)}>
                Start without restoring
              </button>
              {!unfinished && <CopyDetails failure={failure} />}
            </>
          }
        >
          {reason && reason + " "}
          {unfinished || reason
            ? "Your query tabs and history are still saved. "
            : "Your query tabs are saved. Connections need to be opened again. "}
          If restoring them keeps failing, start without them. Nothing is
          deleted: their SQL stays in Settings, under About.
        </EmptyState>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </main>
    </div>
  );
}
