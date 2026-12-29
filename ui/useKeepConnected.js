import { useEffect, useRef, useState } from "react";
import { useStableHandlers } from "./stable";
import { retryDelay, troubleKind, wantsConnection } from "./keepConnected.mjs";

// Coming back to the window can fire several events at once.
const WAKE_EVERY = 5000;

// Opens every saved connection and opens it again when it is lost. `link`
// opens one in the background and `fail` records why one could not be.
// `held` lists connections the user is working on in a dialog.
export function useKeepConnected({
  enabled,
  profiles,
  held,
  link,
  fail,
  wake,
}) {
  // By connection: failures in a row, the retry timer, the running attempt,
  // and whether to leave it alone until the user does something.
  const state = useRef(new Map());
  const [linking, setLinking] = useState([]);
  const latest = useStableHandlers({
    find: (id) => profiles.find((p) => p.id === id),
    wants: (p) => enabled && !held.includes(p?.id) && wantsConnection(p),
    link,
    fail,
    wake,
  });
  const entry = (id) => state.current.get(id) ?? { failures: 0 };
  const patch = (id, change) =>
    state.current.set(id, { ...entry(id), ...change });

  async function attempt(p) {
    try {
      await latest.link(p);
      patch(p.id, { failures: 0 });
      return true;
    } catch (e) {
      const message = e.message ?? String(e);
      const kind = troubleKind(message);
      const failures = entry(p.id).failures + 1;
      const timer =
        kind === "wait" && !entry(p.id).stopped
          ? setTimeout(() => retry(p.id), retryDelay(failures))
          : null;
      patch(p.id, {
        failures,
        timer,
        stopped: entry(p.id).stopped || kind !== "wait",
      });
      latest.fail(p.id, { kind, message });
      return false;
    } finally {
      patch(p.id, { attempt: null });
      setLinking((ids) => ids.filter((id) => id !== p.id));
    }
  }
  // Resolves to whether the connection is open. One attempt at a time.
  function start(p) {
    const running = entry(p.id).attempt;
    if (running) return running;
    clearTimeout(entry(p.id).timer);
    setLinking((ids) => [...ids, p.id]);
    const promise = attempt(p);
    patch(p.id, { attempt: promise, timer: null });
    return promise;
  }
  function retry(id) {
    patch(id, { timer: null });
    const p = latest.find(id);
    if (latest.wants(p) && !entry(id).stopped) start(p);
  }
  function stop(id) {
    clearTimeout(entry(id).timer);
    patch(id, { timer: null, stopped: true });
  }
  function resume(id) {
    clearTimeout(entry(id).timer);
    patch(id, { failures: 0, timer: null, stopped: false });
  }

  useEffect(() => {
    for (const p of profiles) {
      const { timer, stopped, attempt } = entry(p.id);
      if (!timer && !stopped && !attempt && latest.wants(p)) start(p);
    }
  }, [profiles, enabled, held.join()]);

  // A laptop that slept or changed networks is worth another try at once.
  useEffect(() => {
    let woke = 0;
    function onWake() {
      if (document.hidden || Date.now() - woke < WAKE_EVERY) return;
      woke = Date.now();
      for (const [id, { timer }] of state.current)
        if (timer) {
          clearTimeout(timer);
          retry(id);
        }
      latest.wake();
    }
    window.addEventListener("focus", onWake);
    window.addEventListener("online", onWake);
    document.addEventListener("visibilitychange", onWake);
    return () => {
      window.removeEventListener("focus", onWake);
      window.removeEventListener("online", onWake);
      document.removeEventListener("visibilitychange", onWake);
      for (const { timer } of state.current.values()) clearTimeout(timer);
    };
  }, []);

  return {
    linking,
    stop,
    resume,
    stopped: (id) => !!entry(id).stopped,
    // The attempt already running for a connection, if any.
    pending: (id) => entry(id).attempt ?? null,
    // The user asked not to wait for the timer.
    retry: (p) => {
      resume(p.id);
      return start(p);
    },
    // Waits for a session that was just lost to come back.
    async back(id) {
      const p = latest.find(id);
      // The page may not have caught up with the loss yet.
      const lost = p?.lost ?? {
        notes: [],
        transaction: p?.transaction,
        began: p?.began,
      };
      // A refused password is not offered again on every request.
      if (
        !p ||
        entry(id).stopped ||
        !latest.wants({ ...p, tables: undefined, lost })
      )
        return false;
      return start({ ...p, lost });
    },
  };
}
