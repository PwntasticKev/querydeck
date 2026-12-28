import { noteReply } from "./diagnostics.mjs";

// Avoid matching late host replies after the WebView reloads.
let serial = crypto.getRandomValues(new Uint32Array(1))[0] * 1048576;
const pending = new Map();
window.receive = (reply) => {
  const job = pending.get(reply.id);
  if (!job) return;
  // A running export reports how far it is before its final reply.
  if (reply.progress) return job.onProgress?.(reply.progress);
  pending.delete(reply.id);
  noteReply(job.op, reply);
  if (reply.crashed !== undefined)
    crashes.dispatchEvent(
      new CustomEvent("crash", {
        detail: { op: job.op, db: job.db, message: reply.error },
      }),
    );
  if (reply.cancelled)
    job.reject(
      Object.assign(
        new Error(
          "Query cancelled. Earlier statements may have committed. Check the transaction before continuing.",
        ),
        { cancelled: true },
      ),
    );
  else if (reply.error)
    job.reject(
      Object.assign(new Error(reply.error), {
        retired: reply.retired === true,
        crashed: reply.crashed !== undefined,
        lost: reply.lost,
      }),
    );
  else job.resolve(reply);
};
// A connection whose worker hit an internal error is closed on the Rust side,
// whichever request was running. Listeners mark it as disconnected.
export const crashes = new EventTarget();
// Writes outside the SQL editor can end or break a transaction, such as
// MySQL DDL committing implicitly or a failed edit aborting a PostgreSQL
// transaction. Listeners re-check the session once each one settles.
export const writes = new EventTarget();
const writeOps = new Set(["edit", "applyrow", "applycolumn"]);
// Any request can be the one that finds its session gone.
export const losses = new EventTarget();
export function call(op, args = {}, onStart, onProgress) {
  const id = ++serial;
  onStart?.(id);
  const reply = new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, onProgress, op, db: args.db });
    try {
      window.ipc.postMessage(JSON.stringify({ id, op, ...args }));
    } catch (e) {
      pending.delete(id);
      reject(e);
    }
  });
  reply.catch(({ lost, message }) => {
    if (!lost) return;
    const { db, sql, commit } = args;
    const detail = { op, db, sql, commit, message, sent: lost.sent };
    losses.dispatchEvent(new CustomEvent("lost", { detail }));
  });
  if (writeOps.has(op))
    reply
      .finally(() =>
        writes.dispatchEvent(new CustomEvent("write", { detail: args.db })),
      )
      .catch(() => {});
  return reply;
}
export function saved(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}
export function save(key, value) {
  return store(key, JSON.stringify(value));
}
// For a caller that already has the JSON. False when it could not be stored.
export function store(key, json) {
  try {
    localStorage.setItem(key, json);
    return true;
  } catch {
    console.warn("Profile storage unavailable");
    return false;
  }
}

// The server has already removed a queued request from consideration.
// Retire its promise immediately so the tab need not wait for the query ahead.
export async function cancelRequest(db, requestId) {
  const { data } = await call("cancel", { db, requestId });
  if (data.state !== "queued") return data.state;
  const job = pending.get(requestId);
  pending.delete(requestId);
  job?.reject(
    Object.assign(new Error("Cancelled before execution."), { queued: true }),
  );
  return data.state;
}
