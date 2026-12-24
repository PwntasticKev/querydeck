import React from "react";
import { Modal } from "./shared";
import "./review.css";
import { contained } from "./Boundary";

function ReviewDialog({ request, profile, close, confirm }) {
  return (
    <Modal title="Review SQL" close={close}>
      <div className="review">
        <div className="destination">
          {profile.name} · {profile.engine}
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
        <footer>
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className="primary"
            disabled={!request.scope}
            onClick={() => confirm(request.text)}
          >
            Run SQL
          </button>
        </footer>
      </div>
    </Modal>
  );
}
export default contained(ReviewDialog, "dialog");
