// Transaction state is per connection: every tab on it shares one session.
export const states = ["none", "open", "failed", "unknown"];

export function normalizeState(value) {
  return states.includes(value) ? value : "unknown";
}

// Only states the user can act on are shown.
export function visibleState(state) {
  return state === "open" || state === "failed";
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
