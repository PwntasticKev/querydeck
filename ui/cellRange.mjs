// Pure rectangular cell selection for the results grid. Positions are
// [row, column] indexes into the rows shown on the current page and the
// result columns. The anchor stays put while the focus moves, like a
// spreadsheet, so Shift-click and Shift-arrow grow or shrink from one corner.
import { quoteLiteral } from "./copyFormats.mjs";

export function startRange(at) {
  return { anchor: at, focus: at };
}

export function extendRange(range, at) {
  return range ? { anchor: range.anchor, focus: at } : startRange(at);
}

export function bounds(range) {
  const [ar, ac] = range.anchor;
  const [fr, fc] = range.focus;
  return {
    top: Math.min(ar, fr),
    bottom: Math.max(ar, fr),
    left: Math.min(ac, fc),
    right: Math.max(ac, fc),
  };
}

// Cells on screen in the block; hidden columns don't count.
export function cellCount(range, hidden) {
  if (!range) return 0;
  const b = bounds(range);
  let width = b.right - b.left + 1;
  for (const i of hidden ?? []) if (i >= b.left && i <= b.right) width--;
  return (b.bottom - b.top + 1) * width;
}

export function inRange(range, row, column) {
  if (!range) return false;
  const b = bounds(range);
  return (
    row >= b.top && row <= b.bottom && column >= b.left && column <= b.right
  );
}

export function columnRange(column, rowCount) {
  return rowCount > 0
    ? { anchor: [0, column], focus: [rowCount - 1, column] }
    : null;
}

// Moves the focus and keeps it inside the grid. `shown` lists the column
// indexes on screen in order, so hidden columns are stepped over. Steps may
// be infinite to jump to an edge. Without `extend` the range collapses.
export function moveFocus(range, rowStep, columnStep, rowCount, shown, extend) {
  const [r, c] = range.focus;
  const at = Math.max(0, shown.indexOf(c));
  const clamp = (n, size) => Math.max(0, Math.min(size - 1, n));
  const next = [
    clamp(r + rowStep, rowCount),
    shown[clamp(at + columnStep, shown.length)] ?? c,
  ];
  return extend ? { anchor: range.anchor, focus: next } : startRange(next);
}

// Values in screen order: one array per row, left to right, without the
// columns in `hidden`.
export function rangeValues(range, rows, hidden) {
  const b = bounds(range);
  const keep = (_, i) => !hidden?.has(b.left + i);
  return rows
    .slice(b.top, b.bottom + 1)
    .map((row) => row.slice(b.left, b.right + 1).filter(keep));
}

function tsvCell(value) {
  if (value === null) return "";
  return /[\t\r\n"]/.test(value)
    ? '"' + value.replaceAll('"', '""') + '"'
    : value;
}

// A single cell copies as its raw value. A block copies as TSV that pastes
// into a spreadsheet with the same shape, with an optional heading row.
export function rangeTsv(
  range,
  columns,
  rows,
  { headers = false, hidden } = {},
) {
  const values = rangeValues(range, rows, hidden);
  if (!headers && values.length === 1 && values[0].length === 1)
    return values[0][0] ?? "";
  const b = bounds(range);
  const names = columns
    .slice(b.left, b.right + 1)
    .filter((_, i) => !hidden?.has(b.left + i));
  const lines = headers ? [names, ...values] : values;
  return lines.map((row) => row.map(tsvCell).join("\t")).join("\n");
}

// Distinct non-null values as a SQL list, ready for `WHERE x IN ...`.
export function inList(values, engine) {
  const unique = [...new Set(values.filter((v) => v !== null))];
  if (!unique.length) throw new Error("The selection has only null values.");
  return "(" + unique.map((v) => quoteLiteral(v, engine)).join(", ") + ")";
}

const numeric = /^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

// Count and distinct count for any values. When every non-null value is a
// number, also sum, average, minimum, maximum and median.
export function summarize(values) {
  const flat = values.flat().filter((v) => v !== null && v !== "");
  const base = { count: flat.length, distinct: new Set(flat).size };
  if (!flat.length || !flat.every((v) => numeric.test(v.trim()))) return base;
  const numbers = flat.map(Number).sort((a, b) => a - b);
  const sum = numbers.reduce((total, n) => total + n, 0);
  const mid = numbers.length >> 1;
  return {
    ...base,
    sum,
    average: sum / numbers.length,
    min: numbers[0],
    max: numbers[numbers.length - 1],
    median:
      numbers.length % 2 ? numbers[mid] : (numbers[mid - 1] + numbers[mid]) / 2,
  };
}

export const aggregates = [
  ["sum", "Sum"],
  ["average", "Avg"],
  ["min", "Min"],
  ["max", "Max"],
  ["median", "Median"],
  ["count", "Count"],
  ["distinct", "Distinct"],
];

// "12 cells (3 × 4)" for a block of rows and columns, "5 cells" for a line.
// `count` is the cell count with hidden columns left out.
export function blockSize(range, count) {
  const { top, bottom } = bounds(range);
  const rows = bottom - top + 1;
  const columns = count / rows;
  const total = count.toLocaleString() + (count === 1 ? " cell" : " cells");
  return rows > 1 && columns > 1
    ? `${total} (${rows.toLocaleString()} × ${columns.toLocaleString()})`
    : total;
}
