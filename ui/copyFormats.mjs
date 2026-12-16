// Clipboard text for grid rows. Values arrive as strings or null and the
// grid does not know their SQL types, so SQL output quotes every value and
// relies on the database to convert it on insert.
import { parse } from "csv-parse/browser/esm/sync";
import { isBinary } from "./rows.mjs";

export const formats = [
  { id: "tsv", label: "TSV" },
  { id: "json", label: "JSON" },
  { id: "insert", label: "SQL INSERT" },
];

function tsvCell(value) {
  if (value === null) return "";
  if (value === "") return '""';
  return /[\t\r\n"]/.test(value)
    ? '"' + value.replaceAll('"', '""') + '"'
    : value;
}

export function toTsv(columns, rows) {
  return [columns, ...rows]
    .map((row) => row.map(tsvCell).join("\t"))
    .join("\n");
}

// Repeated headings, such as two joined id columns, keep every value.
export function uniqueKeys(columns) {
  const seen = new Map();
  return columns.map((name) => {
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    return n === 1 ? name : name + "_" + n;
  });
}

export function toJson(columns, rows) {
  const keys = uniqueKeys(columns);
  const objects = rows.map((row) =>
    Object.fromEntries(keys.map((key, i) => [key, row[i]])),
  );
  return JSON.stringify(objects, null, 2);
}

export function quoteIdent(name, engine) {
  const q = engine === "MySQL" ? "`" : '"';
  return q + name.replaceAll(q, q + q) + q;
}

export function quoteLiteral(value, engine) {
  if (value === null) return "NULL";
  // MySQL treats backslash as an escape inside strings by default.
  const text = engine === "MySQL" ? value.replaceAll("\\", "\\\\") : value;
  return "'" + text.replaceAll("'", "''") + "'";
}

// `target` is already a quoted, qualified name from the server, or empty
// for results without a verified source table.
export function toInsert(columns, rows, engine, target) {
  if (rows.some((row) => row.some(isBinary)))
    throw new Error(
      "Binary values are shown as placeholders and cannot be copied as SQL.",
    );
  const table = target || "table_name";
  const names = columns.map((c) => quoteIdent(c, engine)).join(", ");
  return rows
    .map(
      (row) =>
        `INSERT INTO ${table} (${names}) VALUES (${row
          .map((v) => quoteLiteral(v, engine))
          .join(", ")});`,
    )
    .join("\n");
}

export function render(format, { columns, rows, engine, target }) {
  if (format === "tsv") return toTsv(columns, rows);
  if (format === "json") return toJson(columns, rows);
  if (format === "insert") return toInsert(columns, rows, engine, target);
  throw new Error("Unknown copy format.");
}

export function parseRow(columns, text) {
  const records = parse(text, {
    delimiter: "\t",
    to: 3,
    cast: (value, context) => (value === "" && !context.quoting ? null : value),
  });
  if (records.length === 2 && columns.every((c, i) => records[0][i] === c))
    records.shift();
  if (records.length !== 1 || records[0].length !== columns.length)
    throw Error("Paste one tab-separated row matching the table columns.");
  return records[0];
}
