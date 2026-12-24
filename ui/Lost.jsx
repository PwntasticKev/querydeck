import React from "react";
import { RefreshCw, Unplug } from "lucide-react";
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
