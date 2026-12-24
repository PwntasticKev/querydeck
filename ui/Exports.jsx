import React from "react";
import { X } from "lucide-react";
import { Icon } from "./shared";
import { exportStatus } from "./exports.mjs";
import "./exports.css";

// One line per export under the tabs, visible whichever tab is open.
export function Exports({ exports: { jobs, cancel, dismiss } }) {
  return jobs.map((job) => {
    const live = job.state === "running" || job.state === "cancelling";
    return (
      <div
        key={job.id}
        className={"export-status " + job.state}
        role={job.state === "failed" ? "alert" : "status"}
      >
        {live && <progress aria-label={"Exporting " + job.name} />}
        <span>
          {exportStatus(job)}
          {live && job.error && " " + job.error}
        </span>
        {live ? (
          <button
            disabled={job.state === "cancelling" || !job.requestId}
            onClick={() => cancel(job)}
          >
            Cancel export
          </button>
        ) : (
          <Icon
            label="Dismiss export message"
            glyph={X}
            onClick={() => dismiss(job.id)}
          />
        )}
      </div>
    );
  });
}
