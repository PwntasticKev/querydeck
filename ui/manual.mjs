import { syntaxTree } from "@codemirror/language";
import { MySQL, schemaCompletionSource } from "@codemirror/lang-sql";

// This is a prompt, not a permission boundary. Inspect the source verbatim:
// quoted semicolons and comments can prompt even when the database ignores them.
export function reviewReason(sql) {
  const text = sql.trim().replace(/;$/, "");
  if (text.includes(";"))
    return "This may run multiple statements. Earlier changes can persist if a later statement fails. Only the last result is shown.";
  if (/\/\*|--|#/.test(text))
    return "Comments can contain executable SQL or hide part of a statement. Review the entire query before running it.";
  if (/^select\b/i.test(text)) return inspectSelect(text);
  if (/^(?:delete|update)\b/i.test(text)) {
    const action = /^delete/i.test(text) ? "delete" : "change";
    return /\bwhere\b/i.test(text)
      ? `This can ${action} every row. Check the outer WHERE clause carefully. Changes may commit immediately.`
      : `No WHERE clause detected. This can ${action} every row in the target table.`;
  }
  if (/^truncate\b/i.test(text))
    return "This can remove all rows from a table. Recovery may require a backup.";
  if (/^(?:create|alter|drop|rename)\b/i.test(text))
    return "This changes the database schema and can lock tables, break dependent queries or remove data. Some engines commit schema changes immediately.";
  if (/^(?:insert|replace|merge)\b/i.test(text))
    return "This can insert or replace rows and trigger other changes. Writes may commit immediately.";
  if (/^(?:begin|start|commit|rollback|end|savepoint|release)\b/i.test(text))
    return "This can start, finish or change a transaction shared by all tabs on this connection. Commit makes pending writes permanent. Rollback can discard them.";
  return "This statement may change data, schema or session state. Check the target and SQL before running it.";
}
// Statements that can change the tables, views or scope the sidebar shows.
// Rollback is here because some engines undo schema changes with it.
const schemaStatement =
  /(?:^|;)\s*(?:create|alter|drop|rename|truncate|comment\s+on|attach|detach|use|set|rollback|call|exec|execute|do)\b/i;
// True when the sidebar should reload its catalog after running sql.
// Plain reads, even ones that call functions, leave the catalog alone.
export function changesSchema(sql) {
  const code = sql.replace(/--[^\n]*|#[^\n]*|\/\*[\s\S]*?\*\//g, " ");
  return schemaStatement.test(code);
}
const commonCalls = new Set(
  "avg count max min sum coalesce ifnull nullif abs lower upper trim length round substr substring cast in exists and or not as where select from distinct over values".split(
    " ",
  ),
);
function inspectSelect(text) {
  if (/\binto\b|:=/i.test(text))
    return "This SELECT can write to a table, file or session variable.";
  if (
    /\bfor\s+(?:no\s+key\s+|key\s+)?(?:update|share)\b|\block\s+in\b/i.test(
      text,
    )
  )
    return "This query can lock rows and block other sessions until the transaction ends.";
  // Anchor the start of each identifier to avoid rescanning long strings.
  const calls =
    /(?:(\.)\s*)?((?<![\p{L}\p{N}_$])[\p{L}\p{N}_$]+|["`\]])\s*\(/gu;
  for (const [, qualified, name] of text.matchAll(calls)) {
    if (qualified || !commonCalls.has(name.toLowerCase()))
      return "This query calls a function that may have side effects. Check what it does before running it.";
  }
  return null;
}

function columnOption(quote, keywords, [label, detail]) {
  const keyword = keywords.has(label.toLowerCase());
  const apply =
    !keyword && /^[a-z_][a-z0-9_]*$/.test(label)
      ? label
      : quote + label.replaceAll(quote, quote + quote) + quote;
  return { label, type: "property", detail, apply };
}

// Delegate dialect-aware alias resolution to CodeMirror. Each table has a
// single marker until the user actually asks to complete its columns.
export function columnSource(dialect, tables, loadColumns) {
  // Share the alias resolver across tabs, but scope fetched columns to
  // the editor that requested them. Closing a tab releases its cache.
  const caches = new WeakMap();
  const keywords = new Set(dialect.spec.keywords?.toLowerCase().split(" "));
  const quote = dialect === MySQL ? "`" : '"';
  const schema = Object.fromEntries(
    tables.map(([table]) => [
      table.replaceAll(".", "\\."),
      [{ label: table, table }],
    ]),
  );
  const resolve = schemaCompletionSource({ dialect, schema });
  return async (context) => {
    const node = syntaxTree(context.state).resolveInner(context.pos, -1);
    if (![".", "Identifier", "Keyword"].includes(node.name)) return null;
    const match = resolve(context);
    const table = match?.options[0]?.table;
    if (!table || context.aborted) return null;
    const owner = context.view ?? resolve;
    if (!caches.has(owner)) caches.set(owner, new Map());
    const cache = caches.get(owner);
    if (!cache.has(table)) {
      cache.set(
        table,
        loadColumns(table)
          .then((rows) => rows.map((row) => columnOption(quote, keywords, row)))
          .catch((error) => {
            cache.delete(table);
            console.warn("Could not complete columns", error.message);
            return [];
          }),
      );
    }
    const options = await cache.get(table);
    return context.aborted || !options.length ? null : { ...match, options };
  };
}
