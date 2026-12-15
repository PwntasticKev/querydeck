// Accept only a narrow, fully consumed SELECT grammar. Result labels alone
// cannot establish provenance. The backend must verify scope and keys too.
const engines = new Set(["SQLite", "PostgreSQL", "MySQL"]);
const special = new Set(
  (
    "all as distinct select from where order by limit offset and or is not null true false " +
    "current_date current_time current_timestamp current_user current_role current_schema " +
    "current_catalog session_user system_user user localtime localtimestamp default " +
    "case end exists union except intersect join returning"
  ).split(" "),
);

function tokenize(sql) {
  // Unsupported punctuation, comments, quoted identifiers and backslash
  // escapes stay read-only across different session quoting modes.
  const pattern =
    /[ \r\n\t]+|[a-z_][a-z_0-9]*|[0-9]+(?:\.[0-9]+)?|'(?:''|[^'\\\0])*'|>=|<=|<>|!=|[=><*,;]/iy;
  const tokens = [];
  while (pattern.lastIndex < sql.length) {
    const match = pattern.exec(sql);
    if (!match) return null;
    if (match[0].trim()) tokens.push(match[0]);
  }
  return tokens;
}

function reader(tokens) {
  let i = 0;
  function take(word) {
    if (tokens[i]?.toLowerCase() !== word) return false;
    i++;
    return true;
  }
  function match(pattern) {
    if (i >= tokens.length || !pattern.test(tokens[i])) return false;
    i++;
    return true;
  }
  function identifier() {
    if (special.has(tokens[i]?.toLowerCase())) return null;
    return match(/^[a-z_][a-z_0-9]*$/i) ? tokens[i - 1] : null;
  }
  function predicate() {
    if (!identifier()) return false;
    if (take("is")) {
      take("not");
      return take("null");
    }
    return (
      match(/^(?:=|<>|!=|<=|>=|<|>)$/) &&
      match(/^(?:[0-9]+(?:\.[0-9]+)?|'.*'|true|false)$/i)
    );
  }

  return {
    take,
    match,
    identifier,
    predicate,
    done: () => i === tokens.length,
  };
}

function parse(tokens) {
  const { take, match, identifier, predicate, done } = reader(tokens);
  if (!take("select")) return null;
  const projection = [];
  if (!take("*")) {
    do {
      const column = identifier();
      if (!column) return null;
      projection.push(column);
    } while (take(","));
  }
  if (!take("from")) return null;
  const name = identifier();
  if (!name) return null;
  if (take("where")) {
    do {
      if (!predicate()) return null;
    } while (take("and") || take("or"));
  }
  if (take("order")) {
    if (!take("by")) return null;
    do {
      if (!identifier()) return null;
      if (!take("asc")) take("desc");
    } while (take(","));
  }
  if (take("limit") && !match(/^[0-9]+$/)) return null;
  if (take("offset") && !match(/^[0-9]+$/)) return null;
  take(";");
  return done() ? { name, projection } : null;
}

function unique(names) {
  return new Set(names.map((n) => n.toLowerCase())).size === names.length;
}

export function candidate(sql, engine, grid, tables) {
  if (
    !engines.has(engine) ||
    typeof sql !== "string" ||
    sql.length > 65536 ||
    !Array.isArray(tables)
  )
    return null;
  const tokens = tokenize(sql);
  const query = tokens && parse(tokens);
  if (!query || !unique(query.projection)) return null;
  const { name, projection } = query;
  const table = engine === "PostgreSQL" ? name.toLowerCase() : name;
  const matches = tables.filter((entry) => {
    const label = entry?.[0];
    return (
      typeof label === "string" &&
      /^[a-z_][a-z_0-9]*$/i.test(label) &&
      (engine === "SQLite"
        ? label.toLowerCase() === table.toLowerCase()
        : label === table)
    );
  });
  if (matches.length !== 1 || matches[0][1] !== "table") return null;
  if (grid === null) return matches[0][0];
  const columns = grid?.columns;
  if (
    !Array.isArray(columns) ||
    !columns.length ||
    columns.some((n) => typeof n !== "string" || !n) ||
    !unique(columns)
  )
    return null;
  if (
    projection.length &&
    (projection.length !== columns.length ||
      projection.some(
        (n, i) =>
          n.toLowerCase() !==
          (engine === "PostgreSQL" ? columns[i] : columns[i].toLowerCase()),
      ))
  )
    return null;
  return matches[0][0];
}
