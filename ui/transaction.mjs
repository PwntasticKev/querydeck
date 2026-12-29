// Transaction state is per connection: every tab on it shares one session.
export const states = ["none", "open", "failed", "unknown"];

export function normalizeState(value) {
  return states.includes(value) ? value : "unknown";
}

// Only states the user can act on are shown.
export function visibleState(state) {
  return state === "open" || state === "failed";
}

// Whether SQL leaves a transaction the user opened, going by its last word on
// the subject. For servers that cannot report the state themselves.
const boundary =
  /(?:^|;)\s*(?:(begin|start\s+transaction|set\b[^;]*\bautocommit\s*=\s*(?:0|off))|commit|rollback(?!\s+(?:work\s+)?to\b)|end|set\b[^;]*\bautocommit)\b/gi;
export function leavesOpen(sql, before = false) {
  const code = sql.replace(/--[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\//g, " ");
  const last = [...code.matchAll(boundary)].at(-1);
  return last ? !!last[1] : before;
}

export function endMessage(name, commit, state) {
  if (!commit)
    return `Roll back the transaction on ${name}? Pending changes from every tab on this connection are discarded.`;
  return state === "failed"
    ? `The transaction on ${name} failed. Committing it rolls it back instead.`
    : `Commit the transaction on ${name}? Pending changes from every tab on this connection become permanent.`;
}

export function disconnectNote(state) {
  return visibleState(state)
    ? " Disconnecting rolls back the open transaction."
    : "";
}

// What quitting now would throw away, or null when nothing is at risk.
// Drafts are restored at launch, so only live work counts.
export function quitWarning(profiles, tabs, exports = 0) {
  const open = profiles.filter((p) => visibleState(p.transaction));
  const running = tabs.filter((t) => t.busy).length;
  const parts = [];
  if (open.length)
    parts.push(
      open.length === 1
        ? "The transaction on " +
            open[0].name +
            " is still open. Quitting rolls back its pending changes."
        : open.length +
            " transactions are still open. Quitting rolls back their pending changes.",
    );
  if (running)
    parts.push(
      (running === 1 ? "A query is" : running + " queries are") +
        " still running and will be stopped.",
    );
  if (exports)
    parts.push(
      (exports === 1 ? "An export is" : exports + " exports are") +
        " still being written and will be discarded.",
    );
  return parts.length ? parts.join(" ") : null;
}
