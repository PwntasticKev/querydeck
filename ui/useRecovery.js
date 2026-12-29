import { useEffect } from "react";
import { losses } from "./ipc";
import { markLost } from "./safety.mjs";

// Marks a connection whose session ended. Tabs, drafts and results are left
// alone. useKeepConnected brings the session back.
export function useRecovery(setProfiles) {
  useEffect(() => {
    function lost({ detail }) {
      setProfiles((list) =>
        list.map((p) => (p.id === detail.db ? markLost(p, detail) : p)),
      );
    }
    losses.addEventListener("lost", lost);
    return () => losses.removeEventListener("lost", lost);
  }, [setProfiles]);
}
