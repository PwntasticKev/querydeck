// Finds the part of the SQL a database error points at, so the error pane
// can select it in the editor. Returns null when the message names nothing
// that appears in the text.
const patterns = [
  // MySQL quotes the rest of the statement from the error onwards.
  /near '([^']{1,40})/,
  // SQLite: near "frm": syntax error. Postgres: at or near "frm".
  /near "([^"]+)"/,
  // SQLite and Postgres name the missing table, column or function.
  /no such (?:table|column|function): ([\w.$]+)/i,
  /(?:relation|column|function|table) "([^"]+)" does not exist/i,
  /Unknown (?:column|table) '([^']+)'/i,
  /Table '(?:[^'.]+\.)?([^']+)' doesn't exist/i,
  /Invalid object name '([^']+)'/i,
  /Invalid column name '([^']+)'/i,
];

export function errorSpot(message, sql) {
  if (!message || !sql) return null;
  for (const pattern of patterns) {
    const found = pattern.exec(message)?.[1]?.trim();
    if (!found) continue;
    // A qualified name may be written as just its last part.
    for (const token of [found, found.split(".").at(-1)]) {
      const at = locate(sql, token);
      if (at >= 0) return { from: at, to: at + token.length, token };
    }
  }
  return null;
}

// The first whole-word, case-insensitive occurrence, or -1.
function locate(sql, token) {
  const lower = sql.toLowerCase();
  const needle = token.toLowerCase();
  const word = /\w/;
  for (
    let at = lower.indexOf(needle);
    at >= 0;
    at = lower.indexOf(needle, at + 1)
  ) {
    const before = sql[at - 1];
    const after = sql[at + needle.length];
    const starts = !word.test(needle[0]) || !before || !word.test(before);
    const ends = !word.test(needle.at(-1)) || !after || !word.test(after);
    if (starts && ends) return at;
  }
  return -1;
}
