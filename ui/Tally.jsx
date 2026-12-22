import React, { useState } from "react";
import { Sigma, Check } from "lucide-react";
import { ContextMenu } from "./ContextMenu";
import { aggregates } from "./cellRange.mjs";
import { saved, save } from "./ipc";

const numberText = new Intl.NumberFormat(undefined, {
  maximumFractionDigits: 4,
});

// The footer figure for a block of cells. Click it to see every aggregate,
// pick which one stays in the footer, and copy it.
export function Tally({ tally, copy }) {
  const [shown, show] = useState(() => saved("aggregate", "sum"));
  const [menu, setMenu] = useState(null);
  const available = aggregates.filter(([id]) => tally[id] !== undefined);
  const [id, label] =
    available.find(([key]) => key === shown) ??
    available.find(([key]) => key === "sum") ??
    available[0];
  const text = (key) => numberText.format(tally[key]);
  return (
    <>
      <button
        className="cell-tally"
        aria-haspopup="menu"
        title="Show other totals for the selected cells"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setMenu({ x: r.left, y: r.top - 8 });
        }}
      >
        <Sigma size={13} />
        {label} {text(id)}
      </button>
      {menu && (
        <ContextMenu
          target={menu}
          name="Totals"
          className="cell-menu tally-menu"
          close={() => setMenu(null)}
        >
          <small>Show in footer and copy</small>
          {available.map(([key, name]) => (
            <button
              key={key}
              aria-pressed={key === id}
              onClick={() => {
                setMenu(null);
                show(key);
                save("aggregate", key);
                // Copy the exact value, not the rounded display.
                copy(String(tally[key]), name.toLowerCase());
              }}
            >
              {key === id ? <Check /> : <span className="menu-gap" />}
              {name}
              <kbd>{text(key)}</kbd>
            </button>
          ))}
        </ContextMenu>
      )}
    </>
  );
}
