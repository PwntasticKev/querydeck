import { parse } from "csv-parse/browser/esm/sync";
import { insertSql } from "./relationSql.mjs";

export const maxBytes = 4 * 1024 * 1024;
export function csvDraft(text, name, engine, { target, fields }) {
  const [columns, ...rows] = parse(text, {
    bom: true,
    skip_empty_lines: true,
    cast(value, context) {
      return value === "" && !context.quoting ? null : value;
    },
    to: 10002,
  });
  if (!rows.length)
    throw Error("Choose a CSV with column names and at least one row.");
  if (rows.length > 10000) throw Error("Import up to 10,000 rows at a time.");
  const available = new Set(fields.map(([name]) => name));
  for (const column of columns)
    if (!available.has(column))
      throw Error("Unknown CSV column: " + (column ?? "(empty)"));
  const encoder = new TextEncoder();
  const repeatedBytes = encoder.encode([target, ...columns].join(", ")).length;
  if (repeatedBytes * rows.length > maxBytes)
    throw Error(
      "The generated SQL exceeds 4 MiB. Import fewer rows at a time.",
    );
  const sql = insertSql(name, engine, { target, columns, rows });
  if (encoder.encode(sql).length > maxBytes)
    throw Error(
      "The generated SQL exceeds 4 MiB. Import fewer rows at a time.",
    );
  return sql;
}
