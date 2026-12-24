// The export formats offered in the dialog. Ids are the wire names that
// src/export_format.rs reads, which also decides the file extension.
import { reviewReason } from "./manual.mjs";

export const exportFormats = [
  {
    id: "csv",
    label: "CSV",
    note: "Binary values are written as placeholders, and text a spreadsheet could run as a formula gets a leading apostrophe.",
  },
  {
    id: "json",
    label: "JSON",
    note: "One array of objects. Integers past 2^53 and exact decimals are strings so no reader rounds them. Binary is \\x hex.",
  },
  {
    id: "ndjson",
    label: "NDJSON",
    note: "One JSON object per line. Integers past 2^53 and exact decimals are strings so no reader rounds them. Binary is \\x hex.",
  },
  {
    id: "insert",
    label: "SQL INSERT",
    note: "One statement per row for the same database engine. Generated columns are left out.",
  },
];

export const formatLabel = (id) =>
  exportFormats.find((format) => format.id === id)?.label ?? "CSV";

// A full export runs the SQL a second time, so only a statement that needs no
// review qualifies: one plain SELECT with no comments, locks or unknown calls.
export function repeatable(sql) {
  return (
    typeof sql === "string" &&
    /^\s*select\b/i.test(sql) &&
    !sql.includes("\0") &&
    !reviewReason(sql)
  );
}

export function exportStatus({ name, format, rows, state, error }) {
  const count = (rows ?? 0).toLocaleString() + (rows === 1 ? " row" : " rows");
  const label = formatLabel(format);
  if (state === "done") return `Exported ${count} of ${name} to ${label}`;
  if (state === "cancelled")
    return `Export of ${name} cancelled. No file was changed.`;
  if (state === "failed") return `Could not export ${name}. ${error}`;
  if (state === "cancelling") return `Cancelling export of ${name}…`;
  return rows
    ? `Exporting ${name} to ${label} · ${count} written`
    : `Exporting ${name} to ${label}…`;
}
