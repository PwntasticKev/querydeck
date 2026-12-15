import { SQLite, PostgreSQL, MySQL } from "@codemirror/lang-sql";
import { Text } from "@codemirror/state";
import { reviewReason } from "./manual.mjs";

const dialects = { SQLite, PostgreSQL, MySQL };
const manual =
  "Can't identify statement boundaries reliably. Select the SQL you want and use Run query.";
const clauses =
  /^(select|from|where|join|having|limit|offset|returning|values|set|union|intersect|except|window|using|fetch|into)$/i;
const join =
  /^(?:(?:left|right|full|inner|cross|natural)\s+(?:outer\s+)?)?join\b/i;
const pair = /^(?:group\s+by|order\s+by|on\s+conflict|on\s+duplicate\s+key)\b/i;

function clauseStarts(node, text) {
  const parts = [];
  let until = -1;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.from < until || child.name === ";") continue;
    if (parts.length && child.name !== "Keyword") continue;
    const word = text.slice(child.from, child.to);
    const sample = text.slice(child.from, child.from + 42);
    const hit = sample.match(join) ?? sample.match(pair);
    if (parts.length && !hit && !clauses.test(word)) continue;
    const label = (hit?.[0] ?? word)
      .slice(0, 32)
      .toLowerCase()
      .replace(/\s+/g, " ");
    until = child.from + (hit?.[0].length ?? word.length);
    parts.push({
      from: child.from,
      label: label.charAt(0).toUpperCase() + label.slice(1),
      end: until,
    });
  }
  return parts;
}

function describe(node, text, doc) {
  const starts = clauseStarts(node, text);
  const parts = starts.map(({ from, end, label }, i) => {
    const to = starts[i + 1]?.from ?? node.to;
    const detail = text
      .slice(end, Math.min(to, end + 100))
      .trim()
      .replace(/;$/, "")
      .replace(/\s+/g, " ");
    return { from, to, line: doc.lineAt(from).number, label, detail };
  });
  const first = parts[0];
  const source = parts.find((p) => p.label === "From" || p.label === "Into");
  const detail = source?.detail || first.detail;
  // Indentation belongs to the statement on that line. At the end of a
  // query, accept trailing spaces without crossing a comment or blank line.
  let start = node.from;
  while (start > 0 && /[ \t]/.test(text[start - 1])) start--;
  const indent = start === 0 || text[start - 1] === "\n";
  let end = node.to;
  while (end < text.length && /[ \t]/.test(text[end])) end++;
  return {
    caretFrom: indent ? start : node.from,
    caretTo: end,
    from: node.from,
    to: node.to,
    line: first.line,
    label: first.label,
    detail,
    parts,
  };
}

// Parse only on demand. Never split a procedural script into runnable fragments.
// The regular Run query path continues to accept explicit selections and full files.
export function outline(text, engine) {
  if (text.length > 131072)
    throw Error(
      "Outline limit is 131,072 characters. Select SQL explicitly to run part of this file.",
    );
  const dialect = dialects[engine];
  if (
    !dialect ||
    /\b(?:trigger|procedure|function|delimiter|atomic|copy|declare)\b|\/\*[!+]|\/\*M!|\\/i.test(
      text,
    ) ||
    (engine === "MySQL" && /--\S/.test(text))
  )
    throw Error(manual);
  const tree = dialect.language.parser.parse(text);
  tree.iterate({
    enter(node) {
      // SQLite treats a bracketed name as a single identifier. CodeMirror
      // represents it as a list and flags punctuation inside it as errors.
      if (
        engine === "SQLite" &&
        node.name === "Brackets" &&
        /^\[[^\[\]]*\]$/.test(text.slice(node.from, node.to))
      )
        return false;
      if (node.type.isError) throw Error(manual);
    },
  });
  const doc = Text.of(text.split("\n"));
  const statements = [];
  let count = 0;
  for (const node of tree.topNode.getChildren("Statement")) {
    if (node.firstChild?.name === ";") continue;
    const item = describe(node, text, doc);
    count += item.parts.length;
    if (count > 1200 || statements.length >= 300)
      throw Error("Outline limit reached. Select SQL explicitly to run it.");
    statements.push(item);
  }
  return statements;
}

export function currentStatement(items, position) {
  // At a shared boundary (e.g. "select 1;delete ...") prefer the
  // statement ending at the caret. An explicit selection is handled below.
  return (
    items.find(({ from, to }) => from < position && position <= to) ??
    items.find(({ from }) => from === position) ??
    items.find(
      ({ caretFrom, caretTo }) => caretFrom <= position && position <= caretTo,
    ) ??
    null
  );
}

function pick(text, items, position, end) {
  if (!Number.isInteger(position) || position < 0 || position > text.length)
    throw Error("Place the cursor inside a SQL statement.");
  if (!Number.isInteger(end) || end < position || end > text.length)
    throw Error("Choose a valid SQL selection.");
  if (position !== end) {
    const selected = items.filter(
      (item) => item.to > position && item.from < end,
    );
    if (selected.length !== 1)
      throw Error(
        "Place the cursor in one statement or use Run selection for the selected SQL.",
      );
    return text.slice(selected[0].from, selected[0].to);
  }
  const last = items.at(-1);
  const item =
    currentStatement(items, position) ??
    (last && position >= last.to && !text.slice(last.to).trim() ? last : null);
  if (!item) throw Error("Place the cursor inside a SQL statement.");
  return text.slice(item.from, item.to);
}

export function statementAt(text, engine, position, end = position) {
  return pick(text, outline(text, engine), position, end);
}

// A CodeMirror Text value is immutable. Cursor movements and repeated runs
// reuse the same document, while typing gives us a fresh cache key.
const parsed = new WeakMap();
export function documentStatement(doc, engine, position, end = position) {
  const hit = parsed.get(doc);
  if (hit?.engine === engine) return pick(hit.text, hit.items, position, end);
  const text = doc.toString();
  const items = outline(text, engine);
  parsed.set(doc, { text, items, engine });
  return pick(text, items, position, end);
}

export function explain(text, engine) {
  const sql = text.trim();
  if (
    !Object.hasOwn(dialects, engine) ||
    !/^select\b/i.test(sql) ||
    reviewReason(sql) ||
    sql.includes("\0")
  )
    throw Error(
      "Choose one plain SELECT without comments, writes, locks or unrecognized function calls to explain its plan.",
    );
  return (engine === "SQLite" ? "EXPLAIN QUERY PLAN " : "EXPLAIN ") + sql;
}
