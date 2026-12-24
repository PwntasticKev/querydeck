import { useRef, useState } from "react";
import { call, cancelRequest } from "./ipc";

const running = (job) => job.state === "running" || job.state === "cancelling";

// Exports outlive the tab they started from, so the workspace tracks them.
// `request` is [op, message] for the bridge. `onRetired` runs when the session
// ended with the export. It alone reports a crash, so none is listed here.
export function useExports(onRetired) {
  const [jobs, setJobs] = useState([]);
  const serial = useRef(0);
  const retired = useRef();
  retired.current = onRetired;
  const patch = (id, change) =>
    setJobs((list) =>
      list.map((job) => (job.id === id ? { ...job, ...change } : job)),
    );
  const dismiss = (id) =>
    setJobs((list) => list.filter((job) => job.id !== id));
  async function start({ db, name, format, request: [op, message] }) {
    const id = ++serial.current;
    // A new export replaces finished messages but never a running one.
    setJobs((list) => [
      ...list.filter(running),
      { id, db, name, format, rows: 0, state: "running" },
    ]);
    try {
      const { data } = await call(
        op,
        { db, format, ...message },
        (requestId) => patch(id, { requestId }),
        ({ rows }) => patch(id, { rows }),
      );
      // Closing the save dialog is not worth a message.
      if (!data) return dismiss(id);
      patch(id, { state: "done", rows: data.rows });
    } catch (e) {
      if (e.cancelled || e.queued) patch(id, { state: "cancelled" });
      else if (e.crashed) dismiss(id);
      // The banner explains the loss. This says only what became of the file.
      else if (e.lost)
        patch(id, {
          state: "failed",
          error: "The connection was lost. No file was changed.",
        });
      else patch(id, { state: "failed", error: e.message });
      if (e.retired) retired.current(db, name, e);
    }
  }
  async function cancel({ id, db, requestId }) {
    patch(id, { state: "cancelling", error: null });
    // The export may finish while the cancel is on its way.
    const resume = (error) =>
      setJobs((list) =>
        list.map((job) =>
          job.id === id && job.state === "cancelling"
            ? { ...job, state: "running", error }
            : job,
        ),
      );
    try {
      if ((await cancelRequest(db, requestId)) === "idle") resume(null);
    } catch (e) {
      resume(e.message);
    }
  }
  return { jobs, start, cancel, dismiss, running: jobs.filter(running) };
}
