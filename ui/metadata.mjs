// Completion metadata for one catalog. Requests share the connection's single
// worker with the user's queries, so at most one is ever waiting there.
// The owner drops the whole queue on a catalog refresh or connection change.
export function metadataQueue(
  request,
  { limit = 24, retry = 5000, now = Date.now } = {},
) {
  const entries = new Map();
  let waiting = [];
  let running = false;

  async function pump() {
    if (running) return;
    const entry = waiting.pop();
    if (!entry) return;
    running = true;
    try {
      entry.value = await request(entry.op, entry.args);
    } catch (error) {
      // Keep the failure for a while: a broken session would otherwise be
      // asked again on every keystroke.
      entry.failed = now();
      console.warn("Could not load completion details", error.message);
      if (error.lost || error.retired) {
        // The session is gone, so nothing still waiting can be answered.
        for (const next of waiting) {
          next.failed = entry.failed;
          next.settle(undefined);
        }
        waiting = [];
      }
    }
    running = false;
    entry.settle(entry.value);
    pump();
  }

  // Resolves to the reply, or undefined when it could not be loaded.
  function load(op, args = {}) {
    const key = JSON.stringify([op, args]);
    const known = entries.get(key);
    if (
      known &&
      !(known.failed !== undefined && now() - known.failed >= retry)
    ) {
      const at = waiting.indexOf(known);
      if (at >= 0) waiting.push(...waiting.splice(at, 1));
      return known.promise;
    }
    const entry = { op, args };
    entry.promise = new Promise((settle) => (entry.settle = settle));
    entries.set(key, entry);
    // The newest request reflects what the user is typing now. Old ones that
    // never started are given up rather than run late.
    waiting.push(entry);
    if (waiting.length > limit) {
      const [old] = waiting.splice(0, 1);
      entries.delete(JSON.stringify([old.op, old.args]));
      old.settle(undefined);
    }
    pump();
    return entry.promise;
  }

  // The loaded reply, null after a failure, undefined when not asked yet.
  function peek(op, args = {}) {
    const entry = entries.get(JSON.stringify([op, args]));
    if (!entry) return undefined;
    if (entry.failed !== undefined)
      return now() - entry.failed >= retry ? undefined : null;
    return entry.value;
  }
  return { load, peek };
}
