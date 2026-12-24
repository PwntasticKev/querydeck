import React, { useState } from "react";
import { CopyButton, system } from "./Boundary";
import {
  SLOW_MS,
  duration,
  recentErrors,
  report,
  slowRequests,
} from "./diagnostics.mjs";
import { asideText, dropAside, listAside } from "./recovery.mjs";

const clock = (at) => new Date(at).toLocaleTimeString();
const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function SetAside() {
  const [items, set] = useState(() => listAside(localStorage));
  const [confirming, confirm] = useState(null);
  if (!items.length) return null;
  return (
    <>
      <h3>Tabs that were not restored</h3>
      <ul>
        {items.map((item) => (
          <li key={item.key}>
            <time>{new Date(item.at).toLocaleString()}</time>
            <span>
              {" "}
              {item.raws.length
                ? "Unreadable saved data"
                : count(item.tabs.length, "query tab", "query tabs") +
                  (item.runs.length
                    ? " and " + count(item.runs.length, "past run", "past runs")
                    : "")}
            </span>{" "}
            <div className="spacer" />
            <CopyButton text={() => asideText(item)}>Copy SQL</CopyButton>
            <button
              type="button"
              className={confirming === item.key ? "danger" : undefined}
              onBlur={() => confirm(null)}
              onClick={() => {
                if (confirming !== item.key) return confirm(item.key);
                dropAside(localStorage, item.key);
                set(listAside(localStorage));
              }}
            >
              {confirming === item.key ? "Delete for good" : "Delete"}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

// Everything shown here comes from this run's memory and stays on this
// computer. See diagnostics.mjs for what is left out and why.
export function Diagnostics({ engine }) {
  const about = { ...system(), engine };
  const [errors] = useState(recentErrors);
  const [slow] = useState(slowRequests);
  return (
    <div className="diagnostics">
      <dl>
        <dt>Version</dt>
        <dd>{about.version}</dd>
        <dt>System</dt>
        <dd>{about.os}</dd>
        <dt>Web engine</dt>
        <dd>{about.web}</dd>
        <dt>Database engine</dt>
        <dd>{engine}</dd>
      </dl>
      <SetAside />
      <h3>Recent internal errors</h3>
      {errors.length ? (
        <ul aria-label="Recent internal errors">
          {errors.map((e, i) => (
            <li key={i}>
              <time>{clock(e.at)}</time>
              <span>
                {e.area}: {e.kind}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p>None since QueryDeck opened.</p>
      )}
      <h3>Recent slow requests</h3>
      {slow.length ? (
        <ul aria-label="Recent slow requests">
          {slow.map((s, i) => (
            <li key={i}>
              <time>{clock(s.at)}</time>
              <span>{s.action}</span>
              <span>{duration(s.ms)}</span>
              <span>{s.outcome}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p>None took longer than {SLOW_MS / 1000} second.</p>
      )}
      <p>
        Kept in memory until you quit and never sent anywhere. SQL, values,
        connection details and file paths are left out.
      </p>
      <div className="diagnostics-copy">
        <CopyButton text={() => report(about, errors, slow)}>
          Copy diagnostics
        </CopyButton>
      </div>
    </div>
  );
}
