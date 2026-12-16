import { quoteIdent, quoteLiteral } from "./copyFormats.mjs";
import { isBinary } from "./rows.mjs";
import { pageSize } from "./tableTools.mjs";

function validName(name) {
  return typeof name === "string" && name && !/[\0\r\n\uFFFD]/.test(name);
}

export function quote(name, engine) {
  if (!["SQLite", "PostgreSQL", "MySQL"].includes(engine) || !validName(name))
    throw Error("Cannot generate SQL for this identifier or database engine.");
  return quoteIdent(name, engine);
}

function relation(name, engine, target) {
  const table = quote(name, engine);
  if (target === undefined)
    return engine === "SQLite" ? '"main".' + table : table;
  const suffix = "." + table;
  const schema =
    engine === "MySQL" ? /^`(?:[^`]|\x60\x60)+`$/u : /^"(?:[^"]|"")+"$/u;
  if (
    !validName(target) ||
    !target.endsWith(suffix) ||
    !schema.test(target.slice(0, -suffix.length))
  )
    throw Error("The selected table does not match the database target.");
  return target;
}

export function querySql(name, engine, target) {
  return `select * from ${relation(name, engine, target)} limit ${pageSize};`;
}

export function destructiveSql(name, engine, action, target) {
  const table = relation(name, engine, target);
  if (action === "drop") return `DROP TABLE ${table};`;
  if (action !== "truncate") throw Error("Unknown table action.");
  return engine === "SQLite"
    ? `DELETE FROM ${table};`
    : `TRUNCATE TABLE ${table};`;
}

// Grid values are display strings or null. Leave type conversion to the
// destination columns and never export placeholders as if they were data.
function literal(value, engine) {
  if (value === null) return "NULL";
  if (typeof value !== "string" || isBinary(value) || /[\0\uFFFD]/.test(value))
    throw Error("Cannot generate SQL for binary data or incomplete text.");
  if (!/[\\\r]/.test(value)) return quoteLiteral(value, engine);
  // Keep CR intact when a draft passes through the editor. Backslash
  // interpretation also varies by database session settings.
  if (engine === "MySQL") {
    const hex = Array.from(new TextEncoder().encode(value), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    return `CONVERT(X'${hex}' USING utf8mb4)`;
  }
  const text = quoteLiteral(value, engine);
  if (engine === "PostgreSQL")
    return "E" + text.replaceAll("\\", "\\\\").replaceAll("\r", "\\r");
  return text.replaceAll("\r", "' || char(13) || '");
}

export function insertSql(name, engine, { columns, rows, target, truncated }) {
  if (truncated) throw Error("The table data is incomplete.");
  if (
    !Array.isArray(columns) ||
    !columns.length ||
    new Set(columns).size !== columns.length ||
    !Array.isArray(rows)
  )
    throw Error("Expected rows with unique column names.");
  const table = relation(name, engine, target);
  const fields = columns.map((column) => quote(column, engine)).join(", ");
  return rows
    .map((row) => {
      if (!Array.isArray(row) || row.length !== columns.length)
        throw Error("The number of values does not match the columns.");
      const values = row.map((value) => literal(value, engine)).join(", ");
      return `INSERT INTO ${table} (${fields}) VALUES (${values});`;
    })
    .join("\n");
}

const reserved = new Set(
  "abstract assert boolean break byte case catch char class const continue default do double else enum extends false final finally float for goto if implements import instanceof int interface long native new null package private protected public return short static strictfp super switch synchronized this throw throws transient true try void volatile while".split(
    " ",
  ),
);

function javaName(input, type) {
  if (!validName(input)) throw Error("Expected a table or column name.");
  const words = input.match(/[\p{L}\p{Nd}]+/gu) ?? [];
  const name = words
    .map((part, index) => {
      const word = part.toUpperCase() === part ? part.toLowerCase() : part;
      const first =
        type || index ? word[0].toUpperCase() : word[0].toLowerCase();
      return first + word.slice(1);
    })
    .join("");
  const prefix = type ? "Table" : "field";
  if (!name || /^\p{Nd}/u.test(name)) return prefix + name;
  return reserved.has(name) ? name + "_" : name;
}

function javaType(sql) {
  const type = sql
    .toLowerCase()
    .replace(/\([^)]*\)/g, "")
    .trim();
  if (type.endsWith("[]")) return "Object[]";
  if (/^bigint unsigned\b/.test(type)) return "java.math.BigInteger";
  if (
    /^(?:tinyint|smallint|mediumint|int\d*|integer|bigint|\w*serial)\b/.test(
      type,
    )
  )
    return "Long";
  if (/^(?:decimal|numeric|money)\b/.test(type)) return "java.math.BigDecimal";
  if (/^(?:real|double|float)\b/.test(type)) return "Double";
  if (/^bool(?:ean)?\b/.test(type)) return "Boolean";
  if (/^(?:\w*blob|bytea|binary|varbinary)\b/.test(type)) return "byte[]";
  if (/^(?:timestamp with time zone|timestamptz)\b/.test(type))
    return "java.time.OffsetDateTime";
  if (/^(?:timestamp|datetime)\b/.test(type)) return "java.time.LocalDateTime";
  if (/^date\b/.test(type)) return "java.time.LocalDate";
  if (/^time\b/.test(type)) return "java.time.LocalTime";
  if (type === "uuid") return "java.util.UUID";
  return "String";
}

export function javaClass(name, columns) {
  if (!Array.isArray(columns) || !columns.length)
    throw Error("No columns found for this table.");
  const base = javaName(name, true);
  const className = ["String", "Object", "Double", "Long", "Boolean"].includes(
    base,
  )
    ? base + "Row"
    : base;
  const used = new Set();
  const fields = columns.map((column) => {
    if (!Array.isArray(column) || typeof column[1] !== "string")
      throw Error("Incomplete column metadata.");
    const original = javaName(column[0], false);
    let field = original;
    for (let n = 2; used.has(field); n++) field = original + n;
    used.add(field);
    return `    public ${javaType(column[1])} ${field};`;
  });
  return `public class ${className} {\n${fields.join("\n")}\n}\n`;
}
