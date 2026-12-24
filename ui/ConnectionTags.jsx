import React from "react";
import { LockKeyhole } from "lucide-react";
import { environmentLabel } from "./projects.mjs";
import { isProduction, writeLock } from "./safety.mjs";
import "./safety.css";

// Shown beside the active connection. Only what changes how careful to be:
// other environments are labelled in the sidebar.
export function ConnectionTags({ profile }) {
  return (
    <>
      {profile.readOnly && (
        <span className="env-tag read-only" title={writeLock(profile)}>
          <LockKeyhole size={12} aria-hidden="true" />
          Read only
        </span>
      )}
      {isProduction(profile) && (
        <span
          className="env-tag env-production"
          title="Production connection. Writes are reviewed before they run."
        >
          {environmentLabel(profile.environment)}
        </span>
      )}
    </>
  );
}
