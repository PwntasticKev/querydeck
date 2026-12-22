// Pure row selection for the results grid. Rows are compared by identity,
// so a reload or an inline edit never carries a stale selection forward.
export const noRows = Object.freeze({ rows: new Set(), anchor: null });

// A plain pick selects one row, `toggle` adds or removes it and `range`
// extends from the last picked row across the current filter and sort.
export function pickRow(selection, visible, row, { range, toggle } = {}) {
  const from = range ? visible.indexOf(selection.anchor) : -1;
  const to = visible.indexOf(row);
  if (from >= 0 && to >= 0)
    return {
      rows: new Set(visible.slice(Math.min(from, to), Math.max(from, to) + 1)),
      anchor: selection.anchor,
    };
  if (!toggle) return { rows: new Set([row]), anchor: row };
  const rows = selection.rows.has(row)
    ? new Set([...selection.rows].filter((r) => r !== row))
    : new Set([...selection.rows, row]);
  return { rows, anchor: row };
}

export function allRows(visible) {
  return { rows: new Set(visible), anchor: visible[0] ?? null };
}

// Copies follow the order on screen, not the order rows were picked in.
export function pickedRows(selection, visible) {
  return selection.rows.size
    ? visible.filter((row) => selection.rows.has(row))
    : [];
}
