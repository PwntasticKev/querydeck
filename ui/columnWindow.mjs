// Which columns of a wide result are in the page, and how wide each one is.
// A result up to COLUMN_LIMIT columns mounts every cell and lets the browser
// size the table. Past it, layout time grows with every mounted cell, so rows
// hold only the columns near the viewport, and widths come from the data.
export const COLUMN_LIMIT = 30;
// Pixels mounted past each side of the viewport, and how far a scroll may go
// before the window follows.
export const OVERSCAN = 600;
export const FOLLOW = 300;
const MAX_CELL = 460; // `td` max-width in style.css
const PADDING = 29; // 14px a side and the 1px rule

// Adds up single-character widths. A cell needs a few table lookups instead
// of a text layout. `advance` measures one character and is asked only once
// for each. Digits share the widest one because the grid uses tabular figures.
export function textMeasurer(advance) {
  const known = new Map();
  let digit = 0;
  for (const d of "0123456789") digit = Math.max(digit, advance(d));
  for (const d of "0123456789") known.set(d, digit);
  known.set("\t", 2 * advance(" "));
  return (text, limit = Infinity) => {
    let width = 0;
    for (const char of text) {
      let w = known.get(char);
      if (w === undefined) known.set(char, (w = advance(char)));
      width += w;
      if (width > limit) return limit;
    }
    return width;
  };
}

// Natural width of every column: its heading or its widest value, whichever
// is wider. `cell` and `head` are textMeasurers for the two fonts.
export function naturalWidths({ columns, rows, cell, head, sorted }) {
  const limit = MAX_CELL - PADDING;
  return columns.map((name, i) => {
    let widest = 0;
    for (const row of rows) {
      const value = row[i] ?? "null";
      const end = value.search(/\r?\n/);
      let w = cell(end < 0 ? value : value.slice(0, end), limit);
      if (end >= 0)
        w += 18 + cell("+" + (value.split("\n").length - 1) + " lines");
      if (w > widest) widest = Math.min(limit, w);
    }
    // The status dot and its gap.
    if (name === "status") widest += 14;
    // The type icon, its gap and, on the sorted column, the arrow.
    const heading = head(name) + 22 + (sorted === i ? 20 : 0);
    return Math.ceil(Math.max(widest, heading) + PADDING) + 1;
  });
}

// Left edge of each shown column, and the total as the last entry.
export function offsetsOf(shown, widths) {
  const offsets = [0];
  for (const i of shown) offsets.push(offsets.at(-1) + widths[i]);
  return offsets;
}

// What a row renders: a column index for each mounted cell and a negative
// number for a gap standing in for that many columns. `pinned` columns stay
// mounted wherever the window is.
export function mountedColumns(shown, offsets, left, width, pinned = []) {
  const from = left - OVERSCAN;
  const to = left + width + OVERSCAN;
  const out = [];
  let gap = 0;
  shown.forEach((i, at) => {
    const near = offsets[at + 1] > from && offsets[at] < to;
    if (!near && !pinned.includes(i)) return void gap++;
    if (gap) out.push(-gap);
    gap = 0;
    out.push(i);
  });
  if (gap) out.push(-gap);
  return out;
}

// Cells in a windowed row carry aria-colindex because their DOM position no
// longer says which column they are. Column 0 is the first result column and
// -1 the row number. A gap is not a column, so it reads as NaN.
export function columnOf(cell) {
  const at = cell.getAttribute("aria-colindex");
  if (at) return Number(at) - 2;
  return cell.classList.contains("column-gap") ? NaN : cell.cellIndex - 1;
}

export function cellIn(row, column) {
  if (!row) return undefined;
  if (column < 0 || !row.closest("table.windowed"))
    return row.cells[column + 1];
  return row.querySelector(`[aria-colindex="${column + 2}"]`) ?? undefined;
}
