// Finds statements that can empty or remove a table, so a production
// connection can ask for deliberate confirmation. Like the write review this
// reads the SQL text and is a prompt, not a permission check.

const wordStart = /[\p{L}_]/u;
const wordPart = /[\p{L}\p{N}_$]/u;

// Words, symbols and quoted text, with the parenthesis depth of each token.
// Comments are dropped, except MySQL's /*! */ whose contents can run.
function scan(sql, engine) {
  const mysql = engine === "MySQL";
  const postgres = engine === "PostgreSQL";
  const statements = [[]];
  let depth = 0;
  const add = (token) => statements.at(-1).push({ ...token, depth });
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    if (sql.startsWith("--", i) || (mysql && c === "#")) {
      const end = sql.indexOf("\n", i);
      i = end < 0 ? sql.length : end;
    } else if (mysql && /^\/\*M?!\d*/.test(sql.slice(i, i + 12))) {
      i += /^\/\*M?!\d*/.exec(sql.slice(i, i + 12))[0].length;
    } else if (sql.startsWith("/*", i)) {
      let open = 0;
      do {
        if (sql.startsWith("/*", i) && (postgres || !open)) {
          open++;
          i += 2;
        } else if (sql.startsWith("*/", i)) {
          open--;
          i += 2;
        } else i++;
      } while (open && i < sql.length);
    } else if (c === "'" || c === '"' || (c === "`" && !postgres)) {
      const escaped =
        (mysql && c !== "`") ||
        (postgres &&
          c === "'" &&
          /(^|[^\p{L}\p{N}_$])e$/iu.test(sql.slice(Math.max(0, i - 2), i)));
      i++;
      while (i < sql.length && (sql[i] !== c || sql[i + 1] === c))
        i += sql[i] === c || (escaped && sql[i] === "\\") ? 2 : 1;
      i++;
      add({ quoted: true });
    } else if (
      postgres &&
      c === "$" &&
      /^\$(?!\d)[\p{L}\p{N}_]*\$/u.test(sql.slice(i))
    ) {
      const [mark] = /^\$[^$]*\$/.exec(sql.slice(i));
      const end = sql.indexOf(mark, i + mark.length);
      const stop = end < 0 ? sql.length : end;
      add({ body: sql.slice(i + mark.length, stop) });
      i = stop + mark.length;
    } else if (wordStart.test(c)) {
      const from = i;
      while (i < sql.length && wordPart.test(sql[i])) i++;
      add({ word: sql.slice(from, i).toLowerCase() });
    } else {
      if (c === ")") depth = Math.max(0, depth - 1);
      if (c === ";") {
        statements.push([]);
        depth = 0;
      } else if (!/\s/.test(c)) add({ symbol: c });
      if (c === "(") depth++;
      i++;
    }
  }
  return statements.filter((tokens) => tokens.length);
}

// DELETE and UPDATE also appear in FOR UPDATE, ON DELETE CASCADE and
// upserts. Only these can come before one that is a statement of its own.
const leads = new Set(
  "explain analyze verbose as begin then else loop do".split(" "),
);
const starts = (before) =>
  !before ||
  before.symbol === "(" ||
  before.symbol === ")" ||
  leads.has(before.word);

function inspect(tokens, engine, found) {
  const words = tokens.map((t) => t.word);
  const first = tokens.findIndex((t) => t.symbol !== "(");
  const kind = words[first];
  tokens.forEach((token, i) => {
    if (!["delete", "update"].includes(token.word)) return;
    // MERGE and ON CONFLICT pick their rows with their own conditions.
    if (kind === "merge" || !starts(tokens[i - 1])) return;
    if (token.word === "update" && words[i - 1] === "do") return;
    for (const later of tokens.slice(i + 1)) {
      if (later.depth < token.depth) break;
      if (later.depth === token.depth && later.word === "where") return;
    }
    found.add(token.word.toUpperCase() + " without WHERE");
  });
  const drop = words.indexOf("drop");
  if (kind === "truncate" || (kind === "alter" && words.includes("truncate")))
    found.add("TRUNCATE");
  if (kind === "drop" || (kind === "alter" && drop > 0)) {
    const what = words[drop + 1];
    found.add(
      kind === "drop" && what
        ? "DROP " + what.toUpperCase()
        : kind === "drop"
          ? "DROP"
          : "ALTER with DROP",
    );
  }
  // An anonymous block runs its body now, not when something calls it.
  if (kind === "do")
    for (const { body } of tokens)
      if (body !== undefined)
        for (const inner of scan(body, engine)) {
          const from = inner.findIndex((t) => !leads.has(t.word));
          if (from >= 0) inspect(inner.slice(from), engine, found);
        }
}

export function dangers(sql, engine) {
  const found = new Set();
  for (const tokens of scan(sql, engine)) inspect(tokens, engine, found);
  return [...found];
}
