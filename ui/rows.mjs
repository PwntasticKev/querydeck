// Pure row helpers for the results grid. Inputs are never mutated.
const compare = new Intl.Collator(undefined, { numeric: true }).compare;
const binaryValue = /^\[binary ·|^<\d+ binary bytes>/;
const binaryKey = /^\[binary ·|^<\d+ binary bytes>|�/;

export function filterRows(rows, filter) {
  if (!filter) return rows;
  const needle = filter.toLowerCase();
  return rows.filter((row) =>
    row.some((v) => v?.toLowerCase().includes(needle)),
  );
}

// The driver returns strings or null. Sort a copy and keep tied rows stable.
export function sortRows(rows, sort) {
  if (!sort) return rows;
  return [...rows].sort(
    (a, b) => sort.sign * compare(a[sort.i] ?? "", b[sort.i] ?? ""),
  );
}

export function keyPairs(row, columns, keys) {
  return keys.map((k) => [k, row[columns.indexOf(k)]]);
}

export function keysEditable(pairs) {
  return pairs.every(([, v]) => v != null && !binaryKey.test(v));
}

export function isBinary(value) {
  return binaryValue.test(value);
}

// A table refresh can reorder columns. Preserve duplicate query headings by index.
export function restoreSort(columns, saved) {
  if (!saved || columns[saved.i] === saved.name) return saved;
  const i = columns.indexOf(saved.name);
  return i < 0 ? null : { ...saved, i };
}
