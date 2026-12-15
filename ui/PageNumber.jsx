import React, { useState } from "react";
import { Modal } from "./shared";
import { pageSize } from "./tableTools.mjs";

// The desktop bridge accepts offsets through u32::MAX.
const lastPage = Math.floor(0xffffffff / pageSize) + 1;
export function PageNumber({ current, total, busy, go }) {
  const [shown, show] = useState(false);
  const [error, fail] = useState("");
  function close() {
    if (!busy) show(false);
  }
  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    const page = e.currentTarget.elements.page.valueAsNumber;
    if (!Number.isSafeInteger(page) || page < 1 || page > (total ?? lastPage))
      return;
    if (page !== current) {
      const message = await go(page);
      if (message) {
        fail(message);
        return;
      }
    }
    show(false);
  }
  return (
    <>
      <button
        className="page-number"
        aria-label="Go to page"
        title="Go to page"
        disabled={busy}
        onClick={() => {
          fail("");
          show(true);
        }}
      >
        Page {current}
        {total != null ? " of " + total : ""}
      </button>
      {shown && (
        <Modal title="Go to page" close={close}>
          <form onSubmit={submit}>
            <label>
              Page number
              <input
                name="page"
                type="number"
                required
                min={1}
                max={total ?? lastPage}
                defaultValue={current}
                onFocus={(e) => e.currentTarget.select()}
                autoFocus
                disabled={busy}
                onInput={() => fail("")}
              />
            </label>
            <small>
              {total != null
                ? "Choose a page from 1 to " + total + " in this result."
                : "Jumps count from the start of the table. Distant pages can take longer."}
            </small>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <footer>
              <button type="button" onClick={close} disabled={busy}>
                Cancel
              </button>
              <button className="primary" disabled={busy}>
                {busy ? "Loading…" : "Go"}
              </button>
            </footer>
          </form>
        </Modal>
      )}
    </>
  );
}
