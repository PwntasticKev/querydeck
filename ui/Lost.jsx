import React from "react";
import { CheckCircle2, KeyRound, RefreshCw, Unplug, X } from "lucide-react";
import { Icon } from "./shared";
import "./safety.css";

// Says what happened to a session that ended and offers the one way on. A
// failed attempt stays here, so a password typed earlier is not asked for
// again just because the network is still down.
export function Lost({ profile, busy, reconnect, details }) {
  const { notes, message, failure } = profile.lost;
  return (
    <section className="lost" role="alert">
      <Unplug size={16} aria-hidden="true" />
      <div>
        <strong>Connection to {profile.name} was lost</strong>
        {notes.map((note) => (
          <p key={note}>{note}</p>
        ))}
        {failure && <p className="failure">Could not reconnect. {failure}</p>}
        <details>
          <summary>Details</summary>
          <pre>{message}</pre>
        </details>
      </div>
      {failure && (
        <button disabled={busy} onClick={details}>
          Connection details
        </button>
      )}
      <button className="primary" disabled={busy} onClick={reconnect}>
        <RefreshCw size={14} />
        {busy ? "Reconnecting…" : "Reconnect"}
      </button>
    </section>
  );
}

// A connection QueryDeck brought back by itself, when something the user
// ran may be affected.
export function Reconnected({ profile, dismiss }) {
  return (
    <section className="lost back" role="status">
      <CheckCircle2 size={16} aria-hidden="true" />
      <div>
        <strong>Reconnected to {profile.name}</strong>
        {profile.recovered.map((note) => (
          <p key={note}>{note}</p>
        ))}
      </div>
      <Icon label="Dismiss" glyph={X} onClick={dismiss} />
    </section>
  );
}

const troubles = {
  password: {
    title: (name) => name + " needs its password",
    action: "Enter password",
  },
  trust: {
    title: (name) => "Check the SSH key for " + name,
    action: "Review",
  },
  wait: { title: (name) => "Can’t connect to " + name, action: "Try now" },
};

// Why the connection in front is not open yet.
export function Trouble({ profile, busy, act, details }) {
  const { kind, message } = profile.trouble;
  const { title, action } = troubles[kind];
  const Glyph = kind === "wait" ? Unplug : KeyRound;
  return (
    <section className="lost" role="status">
      <Glyph size={16} aria-hidden="true" />
      <div>
        <strong>{title(profile.name)}</strong>
        <p>{message}</p>
        {kind === "wait" && <p>QueryDeck keeps trying.</p>}
      </div>
      {kind === "wait" && (
        <button disabled={busy} onClick={details}>
          Connection details
        </button>
      )}
      <button className="primary" disabled={busy} onClick={act}>
        {kind === "wait" && <RefreshCw size={14} />}
        {busy ? "Connecting…" : action}
      </button>
    </section>
  );
}
