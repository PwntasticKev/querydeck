// Explicit imports keep unrelated dialect grammars out of the offline bundle.
import { formatDialect, mysql, postgresql, sqlite } from "sql-formatter";

const dialects = { MySQL: mysql, PostgreSQL: postgresql, SQLite: sqlite };

export function formatSql(sql, engine, keywordCase = "lower") {
  const dialect = dialects[engine];
  if (!dialect) throw new Error("Unsupported SQL dialect.");
  return formatDialect(sql, { dialect, keywordCase });
}
