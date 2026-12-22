// Recently closed tabs, newest last, so Reopen closed tab can bring one back
// with its SQL. Results are not kept: a reopened table reloads its page.
export const CLOSED_LIMIT = 20;

// Remembers `closing` (tabs about to close) at their positions in `tabs`.
export function rememberClosed(stack, tabs, closing, limit = CLOSED_LIMIT) {
  const added = closing.map((t) => ({
    db: t.db,
    table: t.table,
    kind: t.kind,
    title: t.title,
    sql: t.sql,
    savedSql: t.savedSql,
    pinned: t.pinned,
    index: Math.max(
      0,
      tabs.findIndex((x) => x.id === t.id),
    ),
  }));
  return [...stack, ...added].slice(-limit);
}

// The newest entry whose connection is open, and the stack without it.
export function takeClosed(stack, connected) {
  for (let i = stack.length - 1; i >= 0; i--)
    if (connected(stack[i].db))
      return {
        entry: stack[i],
        rest: [...stack.slice(0, i), ...stack.slice(i + 1)],
      };
  return { entry: null, rest: stack };
}
