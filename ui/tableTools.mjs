export const pageSize = 100;

// Remote key verification adds a round trip. Keep inexpensive early
// pages on OFFSET. These are conservative loopback benchmark estimates.
const seekFrom = { SQLite: 0, PostgreSQL: 15000, MySQL: 30000 };

// Always anchor to the raw database order. A grid filter or sort only
// changes the current page's presentation, never the database traversal.
export function nextAnchor(tab, offset, engine) {
  if (tab.kind !== "table") return;
  if (offset === tab.offset) return tab.after;
  if (offset < (seekFrom[engine] ?? Infinity)) return;
  if (!tab.grid?.truncated || offset !== tab.offset + pageSize) return;
  const keys = tab.fields.filter(([, , primary]) => primary === "1");
  if (keys.length !== 1) return;
  const column = keys[0][0];
  const { columns, rows, target } = tab.grid;
  const value = rows.at(-1)?.[columns.indexOf(column)];
  if (typeof value !== "string" || !/^(?:0|-?[1-9]\d{0,18})$/.test(value))
    return;
  return { target, column, value };
}

// The Rust page response contains a fully qualified, already quoted target.
// Only accept exactly two delimited identifiers in the current dialect.
export function selectionSql(engine, target, columns) {
  const mysql = engine === "MySQL";
  const q = mysql ? "`" : '"';
  const qualified = mysql
    ? /^`(?:[^`]|\x60\x60)+`\.`(?:[^`]|\x60\x60)+`$/u
    : /^"(?:[^"]|"")+"\."(?:[^"]|"")+"$/u;
  if (
    !["SQLite", "PostgreSQL", "MySQL"].includes(engine) ||
    typeof target !== "string" ||
    !qualified.test(target) ||
    /[\0\r\n]/.test(target) ||
    !columns.length ||
    columns.some(
      (name) => typeof name !== "string" || !name || /[\0\r\n]/.test(name),
    )
  )
    throw Error("Cannot generate a query for these identifiers.");
  // Qualify fields so SQLite won't interpret a missing column as a string.
  const names = columns.map((name) => "t." + q + name.replaceAll(q, q + q) + q);
  return (
    "select\n  " +
    names.join(",\n  ") +
    "\nfrom " +
    target +
    " as t\nlimit 100;"
  );
}
