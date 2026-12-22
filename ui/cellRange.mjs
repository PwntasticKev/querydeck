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

export function cellCount(range) {
  if (!range) return 0;
  const b = bounds(range);
  return (b.bottom - b.top + 1) * (b.right - b.left + 1);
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

// Moves the focus one step and keeps it inside the grid. Without `extend`
// the range collapses to the new cell.
export function moveFocus(
  range,
  rowStep,
  columnStep,
  rowCount,
  columnCount,
  extend,
) {
  const [r, c] = range.focus;
  const next = [
    Math.max(0, Math.min(rowCount - 1, r + rowStep)),
    Math.max(0, Math.min(columnCount - 1, c + columnStep)),
  ];
  return extend ? { anchor: range.anchor, focus: next } : startRange(next);
}

// Values in screen order: one array per row, left to right.
export function rangeValues(range, rows) {
  const b = bounds(range);
  return rows
    .slice(b.top, b.bottom + 1)
    .map((row) => row.slice(b.left, b.right + 1));
}

function tsvCell(value) {
  if (value === null) return "";
  return /[\t\r\n"]/.test(value)
    ? '"' + value.replaceAll('"', '""') + '"'
    : value;
}

// A single cell copies as its raw value. A block copies as TSV that pastes
// into a spreadsheet with the same shape, with an optional heading row.
export function rangeTsv(range, columns, rows, { headers = false } = {}) {
  const values = rangeValues(range, rows);
  if (!headers && values.length === 1 && values[0].length === 1)
    return values[0][0] ?? "";
  const b = bounds(range);
  const lines = headers
    ? [columns.slice(b.left, b.right + 1), ...values]
    : values;
  return lines.map((row) => row.map(tsvCell).join("\t")).join("\n");
}

// Distinct non-null values as a SQL list, ready for `WHERE x IN ...`.
export function inList(values, engine) {
  const unique = [...new Set(values.filter((v) => v !== null))];
  if (!unique.length) throw new Error("The selection has only null values.");
  return "(" + unique.map((v) => quoteLiteral(v, engine)).join(", ") + ")";
}

const numeric = /^-?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;

// Count, and sum and average when every non-null value is a number.
export function summarize(values) {
  const flat = values.flat().filter((v) => v !== null && v !== "");
  if (!flat.length || !flat.every((v) => numeric.test(v.trim())))
    return { count: flat.length };
  const sum = flat.reduce((total, v) => total + Number(v), 0);
  return { count: flat.length, sum, average: sum / flat.length };
}
