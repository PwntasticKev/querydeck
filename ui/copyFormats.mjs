// Clipboard text for grid rows. Values arrive as strings or null and the
// grid does not know their SQL types, so SQL output quotes every value and
// relies on the database to convert it on insert.
import { parse } from "csv-parse/browser/esm/sync";
import { isBinary } from "./rows.mjs";

export const formats = [
  { id: "tsv", label: "TSV" },
  { id: "csv", label: "CSV" },
  { id: "markdown", label: "Markdown" },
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

// Repeated headings, such as two joined id columns, keep every value. The
// suffix skips names that are taken, as in src/export_format.rs.
export function uniqueKeys(columns) {
  const taken = new Set(columns);
  const used = new Set();
  return columns.map((name) => {
    let key = name;
    for (let n = 2; used.has(key) || (key !== name && taken.has(key)); n++)
      key = name + "_" + n;
    used.add(key);
    return key;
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

const reserved = new Set(
  (
    "all and as asc between by case check column constraint create default " +
    "delete desc distinct drop else end exists from group having in index " +
    "insert into is join key like limit not null offset on or order primary " +
    "references select set table then to union unique update user using " +
    "values when where with"
  ).split(" "),
);

// A name to type into SQL: bare when it is a plain lowercase identifier
// and not a keyword, quoted for the engine otherwise.
export function sqlName(name, engine) {
  return /^[a-z_][a-z0-9_]*$/.test(name) && !reserved.has(name)
    ? name
    : quoteIdent(name, engine);
}

export function quoteLiteral(value, engine) {
  if (value === null) return "NULL";
  // MySQL treats backslash as an escape inside strings by default.
  const text = engine === "MySQL" ? value.replaceAll("\\", "\\\\") : value;
  return "'" + text.replaceAll("'", "''") + "'";
}

// A WHERE condition matching these values in one column: `=` for one value,
// IN for several, and IS NULL folded in when a null is among them.
export function toCondition(column, values, engine) {
  const name = sqlName(column, engine);
  const unique = [...new Set(values.filter((v) => v !== null))];
  if (unique.some(isBinary))
    throw new Error("Binary values cannot be copied as SQL.");
  const nulls = values.includes(null);
  const literal = (v) => quoteLiteral(v, engine);
  const match = !unique.length
    ? null
    : unique.length === 1
      ? `${name} = ${literal(unique[0])}`
      : `${name} IN (${unique.map(literal).join(", ")})`;
  if (!nulls) return match;
  return match ? `(${match} OR ${name} IS NULL)` : `${name} IS NULL`;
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

// RFC 4180: quote fields with commas, quotes or line breaks. Null is an
// empty field and an empty string is a quoted empty field, as in TSV.
function csvCell(value) {
  if (value === null) return "";
  if (value === "") return '""';
  return /[",\r\n]/.test(value)
    ? '"' + value.replaceAll('"', '""') + '"'
    : value;
}

export function toCsv(columns, rows) {
  return [columns, ...rows]
    .map((row) => row.map(csvCell).join(","))
    .join("\r\n");
}

// Pipes are escaped and line breaks become <br> so each row stays on one
// line. Null shows as an italic marker so it differs from empty text.
function markdownCell(value) {
  if (value === null) return "*null*";
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("|", "\\|")
    .replace(/\r?\n/g, "<br>");
}

export function toMarkdown(columns, rows) {
  const line = (cells) => "| " + cells.join(" | ") + " |";
  return [
    line(columns.map((c) => markdownCell(c))),
    line(columns.map(() => "---")),
    ...rows.map((row) => line(row.map(markdownCell))),
  ].join("\n");
}

export function render(format, { columns, rows, engine, target }) {
  if (format === "tsv") return toTsv(columns, rows);
  if (format === "csv") return toCsv(columns, rows);
  if (format === "markdown") return toMarkdown(columns, rows);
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
