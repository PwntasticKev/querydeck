import React, { useEffect } from "react";
import { CircleDot, CircleAlert, Check, Undo2 } from "lucide-react";
import { call, writes } from "./ipc";
import { endMessage, normalizeState, visibleState } from "./transaction.mjs";
import "./transaction.css";

// Reads the session's state without changing it. Failures leave the state
// unknown rather than interrupting the workflow that triggered the check.
export async function probeTransaction(db) {
  try {
    return normalizeState((await call("transaction", { db })).data.state);
  } catch {
    return "unknown";
  }
}

export function useTransactions({
  profiles,
  tabs,
  setProfiles,
  modal,
  error,
  refresh,
}) {
  function store(db, transaction) {
    setProfiles((list) =>
      list.map((p) => {
        if (p.id !== db || p.lost) return p;
        // `began` only stands in while the server cannot say.
        const began = transaction === "unknown" ? p.began : undefined;
        return { ...p, transaction, began };
      }),
    );
  }
  async function track(db) {
    store(db, await probeTransaction(db));
  }
  useEffect(() => {
    const written = (e) => track(e.detail);
    writes.addEventListener("write", written);
    return () => writes.removeEventListener("write", written);
  }, []);
  function end(db, commit) {
    const p = profiles.find((x) => x.id === db);
    if (!p) return;
    // A queued COMMIT would make another tab's running write permanent
    // before its result is seen.
    if (tabs.some((t) => t.db === db && t.busy))
      return error(
        "Wait for running requests on this connection to finish first.",
      );
    modal({
      message: endMessage(p.name, commit, p.transaction),
      label: commit ? "Commit" : "Roll back",
      action: async () => {
        try {
          const { data } = await call("endtransaction", { db, commit });
          store(db, normalizeState(data.state));
        } catch (e) {
          if (e.lost) return;
          await track(db);
          return error(e.message);
        }
        await refresh(db);
      },
    });
  }
  return { track, end };
}

export function TransactionState({ state, busy, onEnd }) {
  if (!visibleState(state)) return null;
  const failed = state === "failed";
  return (
    <span
      className={"transaction " + state}
      role="status"
      title={failed ? "Transaction failed" : "Transaction open"}
    >
      {failed ? <CircleAlert size={14} /> : <CircleDot size={14} />}
      <span className="wide">
        {failed ? "Transaction failed" : "Transaction open"}
      </span>
      {!failed && (
        <button
          type="button"
          disabled={busy}
          aria-label="Commit"
          title="Commit the transaction shared by this connection's tabs"
          onClick={() => onEnd(true)}
        >
          <Check size={14} />
          <span className="wide">Commit</span>
        </button>
      )}
      <button
        type="button"
        disabled={busy}
        aria-label="Roll back"
        title="Roll back the transaction shared by this connection's tabs"
        onClick={() => onEnd(false)}
      >
        <Undo2 size={14} />
        <span className="wide">Roll back</span>
      </button>
    </span>
  );
}
