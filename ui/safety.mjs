// What a connection's settings and state allow, and the reason to show when
// something is turned off. Rust enforces read only; this only explains it.
import { environmentLabel } from "./projects.mjs";
import { leavesOpen } from "./transaction.mjs";

export const isProduction = (profile) => profile.environment === "production";

// Names the environment wherever a dialog names the connection it changes.
export function connectionLabel(profile) {
  const environment = environmentLabel(profile.environment);
  return environment ? profile.name + " · " + environment : profile.name;
}

// Why this connection cannot be changed right now, or "" when it can.
export function writeLock(profile) {
  if (profile.lost)
    return "The connection was lost. Reconnect to make changes.";
  if (profile.readOnly)
    return "This connection is read only. To make changes, turn off Read only under Edit connection.";
  return "";
}

const changes = ["edit", "applyrow", "applycolumn"];
const commits = /(?:^|;)\s*(?:commit|end)\b/i;
const begins = /(?:^|;)\s*(?:begin|start\s+transaction|set\b.*\bautocommit)\b/i;

function requestNote({ op, sent, commit }) {
  if (op === "query")
    return sent
      ? "The statement that was running may have completed. Check the data before you run it again."
      : "Your statement was not sent.";
  if (changes.includes(op))
    return sent
      ? "The change you were saving may have completed. Check the data before you repeat it."
      : "Your change was not sent.";
  if (op === "endtransaction" && !sent)
    return commit ? "Your commit was not sent." : "";
  return "";
}

function transactionNote({ op, sent, commit, sql = "" }, transaction) {
  const script = sent && op === "query" ? sql : "";
  const ending =
    (sent && op === "endtransaction" && commit) || commits.test(script);
  if (transaction === "open" || transaction === "failed")
    return ending
      ? "The open transaction was lost while it was being committed. Check whether its changes were saved."
      : "The open transaction was lost. The server rolls back its uncommitted changes.";
  if (transaction === "unknown" || begins.test(script))
    return "If a transaction was open, it was lost and its uncommitted changes are rolled back.";
  return "";
}

// Everything the user needs to know about a session that ended, in the order
// it matters. `request` is the one that found out.
export function lossNotes(request, transaction) {
  return [
    transactionNote(request, transaction),
    requestNote(request),
    "Drafts and earlier results stay open. Reconnecting starts a new session and runs nothing.",
  ].filter(Boolean);
}

// The profile once a request has found its session gone. The first request to
// notice decides what is reported, except that one the user started, waiting
// behind a background lookup, still has to say it was not sent.
export function markLost(profile, request) {
  const said = profile.lost;
  if (!profile.tables && !(said && !said.asked && requestNote(request)))
    return profile;
  const transaction = said ? said.transaction : profile.transaction;
  const script = request.op === "query" && request.sent ? request.sql : "";
  const began = said ? said.began : leavesOpen(script ?? "", profile.began);
  return {
    ...profile,
    tables: undefined,
    retired: true,
    transaction: null,
    began: undefined,
    lost: {
      ...said,
      notes: lossNotes(request, transaction),
      message: said?.message ?? request.message,
      asked: !!requestNote(request),
      transaction,
      began,
    },
  };
}

// A server that answers but refuses the sign-in needs the password again.
// Anything else is worth retrying with the one used earlier in this run.
export const signInRefused = (message) =>
  /password|access denied|authentication|permission denied|not permitted to log in|passphrase/i.test(
    message,
  );
