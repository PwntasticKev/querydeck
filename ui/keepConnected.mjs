// Which connections QueryDeck opens by itself, and what it does when one
// cannot be opened. useKeepConnected runs this.
import { signInRefused } from "./safety.mjs";
import { visibleState } from "./transaction.mjs";
import { unknownHostKey } from "./ssh.mjs";

const SECOND = 1000;
const WAITS = [3, 10, 30, 60, 120, 300].map((s) => s * SECOND);

// How long to wait before the next try, after this many failures in a row.
export const retryDelay = (failures) =>
  WAITS[Math.min(Math.max(failures, 1), WAITS.length) - 1];

// "password" and "trust" need the user, so they are not tried again until
// something changes. Anything else can clear up by itself.
export function troubleKind(message) {
  if (unknownHostKey({ message }) || /SSH host key/i.test(message))
    return "trust";
  return signInRefused(message) ? "password" : "wait";
}

// A lost transaction ends with the user's own click. Coming back quietly
// would let the next statement commit on its own.
const lostWork = (p) =>
  !!p.lost && (visibleState(p.lost.transaction) || !!p.lost.began);

// Whether a connection that is not open should be. A session closed by an
// internal error stays closed: opening it again could repeat the crash.
export const wantsConnection = (p) =>
  !!p?.id &&
  p.id !== "sample" &&
  !p.tables &&
  !(p.retired && !p.lost) &&
  !lostWork(p);

// Without its password this can only fail, so ask instead of trying.
export const needsSecret = (p, login) =>
  p.ssh?.auth === "password" && !login.secret && !p.savedLogin;

// What still has to be said once a lost connection is back. The last note
// only describes the wait.
export const lastingNotes = (lost) =>
  lost?.asked || visibleState(lost?.transaction) ? lost.notes.slice(0, -1) : [];

export function statusLabel(p, pending) {
  if (pending) return "Connecting…";
  if (p.lost) return "Connection lost";
  return (
    {
      password: "Password needed",
      trust: "SSH key needs a check",
      wait: "Can’t connect",
    }[p.trouble?.kind] ?? "Disconnected"
  );
}
