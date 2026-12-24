import { useEffect } from "react";
import { losses } from "./ipc";
import { lossNotes } from "./safety.mjs";

// Marks a connection whose session ended. The first request to notice
// decides what is reported; the ones queued behind it add nothing. Tabs,
// drafts and results are left alone, and nothing reconnects by itself.
export function useRecovery(setProfiles) {
  useEffect(() => {
    function lost({ detail }) {
      setProfiles((list) =>
        list.map((p) =>
          p.id === detail.db && p.tables
            ? {
                ...p,
                tables: undefined,
                retired: true,
                transaction: null,
                lost: {
                  notes: lossNotes(detail, p.transaction),
                  message: detail.message,
                },
              }
            : p,
        ),
      );
    }
    losses.addEventListener("lost", lost);
    return () => losses.removeEventListener("lost", lost);
  }, [setProfiles]);
}
