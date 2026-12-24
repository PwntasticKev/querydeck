import React, { useState } from "react";
import { TriangleAlert } from "lucide-react";
import { Modal } from "./shared";
import { environmentLabel } from "./projects.mjs";
import { isProduction, writeLock } from "./safety.mjs";
import "./review.css";
import { contained } from "./Boundary";

function ReviewDialog({ request, profile, close, confirm }) {
  const [typed, type] = useState("");
  const production = isProduction(profile);
  const environment = environmentLabel(profile.environment);
  const lock = writeLock(profile);
  // Statements that empty or remove a table on production need the
  // connection's name, which a habitual Enter cannot supply.
  const dangers = lock ? [] : (request.dangers ?? []);
  const name = profile.name.trim();
  const ready =
    !!request.scope &&
    !profile.lost &&
    (!dangers.length || typed.trim() === name);
  return (
    <Modal title="Review SQL" close={close}>
      <div className="review">
        {production && (
          <div className="production-note">
            <TriangleAlert size={16} aria-hidden="true" />
            <span>
              This runs on <strong>{name}</strong>, a production connection.
            </span>
          </div>
        )}
        <div className="destination">
          {profile.name} · {profile.engine}
          {environment && (
            <span className={"env-tag env-" + profile.environment}>
              {environment}
            </span>
          )}
        </div>
        {profile.host && (
          <small>
            {profile.user}@{profile.host}:{profile.port}
          </small>
        )}
        {profile.path && <small>{profile.path}</small>}
        <small>Current session · {request.scope ?? "Checking…"}</small>
        <p>{request.reason}</p>
        <small>{request.label}</small>
        <pre tabIndex={0}>{request.text}</pre>
        {lock && <p>{lock}</p>}
        {dangers.length > 0 && (
          <label className="confirm-name">
            <span>
              Contains {dangers.join(", ")}. Type <strong>{name}</strong> to
              confirm.
            </span>
            <input
              autoFocus
              autoComplete="off"
              spellCheck="false"
              aria-label="Connection name to confirm"
              value={typed}
              onChange={(e) => type(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && ready) confirm(request.text);
              }}
            />
          </label>
        )}
        <footer>
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className={production ? "primary on-production" : "primary"}
            disabled={!ready}
            onClick={() => confirm(request.text)}
          >
            {production ? "Run on production" : "Run SQL"}
          </button>
        </footer>
      </div>
    </Modal>
  );
}
export default contained(ReviewDialog, "dialog");
