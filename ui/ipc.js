import { noteReply } from "./diagnostics.mjs";

// Avoid matching late host replies after the WebView reloads.
let serial = crypto.getRandomValues(new Uint32Array(1))[0] * 1048576;
const pending = new Map();
window.receive = (reply) => {
  const job = pending.get(reply.id);
  if (!job) return;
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
export function call(op, args = {}, onStart) {
  const id = ++serial;
  onStart?.(id);
  const reply = new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, op, db: args.db });
    try {
      window.ipc.postMessage(JSON.stringify({ id, op, ...args }));
    } catch (e) {
      pending.delete(id);
      reject(e);
    }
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
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    console.warn("Profile storage unavailable");
  }
}

// The server has already removed a queued request from consideration.
// Retire its promise immediately so the tab need not wait for the query ahead.
export async function cancelRequest(db, requestId) {
  const { data } = await call("cancel", { db, requestId });
  if (data.state !== "queued") return;
  const job = pending.get(requestId);
  pending.delete(requestId);
  job?.reject(
    Object.assign(new Error("Cancelled before execution."), { queued: true }),
  );
}
