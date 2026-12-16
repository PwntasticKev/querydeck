//! Session-wide state that every tab on a connection shares.
use crate::{Database, Result};
use serde::Serialize;

/// Whether the connection's session is inside a transaction. The probes
/// below only read state, so checking never starts, ends or changes one.
#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Transaction {
    /// Autocommit: each statement commits on its own.
    None,
    /// Uncommitted work may be pending until Commit or Rollback.
    Open,
    /// PostgreSQL refuses further statements until Rollback.
    Failed,
    /// The server did not let QueryDeck check.
    Unknown,
}

// pg_error reports SQLSTATE 25P02 with this fixed text whatever the server's
// message language.
const PG_ABORTED: &str = crate::pg_stream::IN_FAILED_TRANSACTION;

// In PostgreSQL, statement_timestamp() equals now() only during the first
// statement of a transaction, so a separate probe differs from now() exactly
// when an earlier statement opened the block.
const PG_PROBE: &str = "SELECT now() <> statement_timestamp()";

// A session with autocommit off is always inside a transaction. Otherwise a
// transaction holds its table metadata locks until it ends, while autocommit
// statements release theirs, including this probe's own. Unlike
// information_schema.innodb_trx, this view is not cached between reads. The
// middle column says whether the lock instrument is on and this session is
// visible: MariaDB and MySQL 5.7 ship with it off and would otherwise report
// an empty, misleading lock list.
const MYSQL_PROBE: &str = "SELECT @@autocommit,
  @@performance_schema = 1
    AND (SELECT enabled FROM performance_schema.setup_instruments WHERE name = 'wait/lock/metadata/sql/mdl') = 'YES'
    AND EXISTS (SELECT 1 FROM performance_schema.threads WHERE processlist_id = connection_id()),
  (SELECT count(*) FROM performance_schema.metadata_locks
   WHERE owner_thread_id = (SELECT thread_id FROM performance_schema.threads WHERE processlist_id = connection_id())
   AND lock_duration = 'TRANSACTION' AND object_type = 'TABLE'
   AND object_schema NOT IN ('performance_schema', 'information_schema', 'mysql', 'sys'))";
// MariaDB reports the state directly. MySQL rejects the variable.
const MARIADB_PROBE: &str = "SELECT @@autocommit, @@in_transaction";
const MYSQL_AUTOCOMMIT: &str = "SELECT @@autocommit";

impl Database {
    pub fn transaction(&mut self) -> Result<Transaction> {
        match self {
            Self::Local(conn) => Ok(if conn.is_autocommit() {
                Transaction::None
            } else {
                Transaction::Open
            }),
            Self::Remote(_, false) => match self.query(PG_PROBE) {
                Ok(grid) => Ok(match first(&grid.rows) {
                    Some("t") => Transaction::Open,
                    Some("f") => Transaction::None,
                    _ => Transaction::Unknown,
                }),
                Err(e) if e.starts_with(PG_ABORTED) => Ok(Transaction::Failed),
                Err(e) => Err(e),
            },
            Self::Remote(_, true) => {
                if let Ok(grid) = self.query(MYSQL_PROBE) {
                    let row = grid.rows.first().ok_or("No transaction state")?;
                    if row[1].as_deref() == Some("1") {
                        return Ok(mysql_state(row[0].as_deref(), row[2].as_deref()));
                    }
                }
                if let Ok(grid) = self.query(MARIADB_PROBE) {
                    let row = grid.rows.first().ok_or("No transaction state")?;
                    return Ok(mysql_state(row[0].as_deref(), row[1].as_deref()));
                }
                // Without performance schema access only autocommit is visible.
                let grid = self.query(MYSQL_AUTOCOMMIT)?;
                Ok(match first(&grid.rows) {
                    Some("0") => Transaction::Open,
                    _ => Transaction::Unknown,
                })
            }
        }
    }

    /// Ends the session's transaction and reports the state afterwards.
    pub fn end_transaction(&mut self, commit: bool) -> Result<Transaction> {
        self.query(if commit { "COMMIT" } else { "ROLLBACK" })?;
        self.transaction()
    }
}

/// The schemas (PostgreSQL) or databases (MySQL) a session can switch to.
#[derive(Serialize)]
pub struct Schemas {
    current: Option<String>,
    names: Vec<String>,
}

const PG_SCHEMAS: &str = "SELECT nspname FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema' AND has_schema_privilege(oid, 'USAGE') ORDER BY nspname";
const MYSQL_SCHEMAS: &str = "SELECT schema_name FROM information_schema.schemata WHERE schema_name NOT IN ('information_schema', 'mysql', 'performance_schema', 'sys') ORDER BY schema_name";
const SQLITE_ONE: &str = "SQLite connections browse one database file.";

impl Database {
    pub fn schemas(&mut self) -> Result<Schemas> {
        let (list, current) = match self {
            Self::Local(_) => return Err(SQLITE_ONE.into()),
            Self::Remote(_, true) => (MYSQL_SCHEMAS, "SELECT database()"),
            Self::Remote(_, false) => (PG_SCHEMAS, "SELECT current_schema()"),
        };
        let names = self
            .query(list)?
            .rows
            .into_iter()
            .filter_map(|row| row.into_iter().next().flatten())
            .collect();
        let current = first(&self.query(current)?.rows).map(str::to_owned);
        Ok(Schemas { current, names })
    }

    /// Makes `name` the session's current schema or database for every tab
    /// on the connection, and returns the new session scope.
    pub fn use_schema(&mut self, name: &str) -> Result<String> {
        if name.is_empty() || name.contains('\0') {
            return Err("Choose a schema.".into());
        }
        match self {
            Self::Local(_) => return Err(SQLITE_ONE.into()),
            Self::Remote(_, true) => {
                self.query(&format!("USE {}", crate::quote(name, '`')))?;
            }
            Self::Remote(_, false) => self.pg_search_path(name)?,
        }
        self.scope()
    }

    // Puts the schema first and keeps the rest of the existing path, so
    // functions and types found through it, such as extensions in public,
    // still resolve.
    fn pg_search_path(&mut self, name: &str) -> Result<()> {
        let literal = |text: &str| format!("E{}", crate::quote(&text.replace('\\', "\\\\"), '\''));
        let rest = self.query(&format!(
            "SELECT quote_ident(s) FROM unnest(current_schemas(false)) WITH ORDINALITY AS u(s, n) WHERE s <> {} ORDER BY n",
            literal(name)
        ))?;
        let previous = self.query("SELECT current_setting('search_path')")?;
        let quoted = self.query(&format!("SELECT quote_ident({})", literal(name)))?;
        let quoted = first(&quoted.rows).ok_or("Choose a schema.")?.to_owned();
        let path = std::iter::once(quoted)
            .chain(
                rest.rows
                    .into_iter()
                    .filter_map(|row| row.into_iter().next().flatten()),
            )
            .collect::<Vec<_>>()
            .join(", ");
        self.query(&format!(
            "SELECT set_config('search_path', {}, false)",
            literal(&path)
        ))?;
        if first(&self.query("SELECT current_schema()")?.rows) == Some(name) {
            return Ok(());
        }
        if let Some(old) = first(&previous.rows).map(str::to_owned) {
            self.query(&format!(
                "SELECT set_config('search_path', {}, false)",
                literal(&old)
            ))?;
        }
        Err(format!(
            "Schema {name} does not exist or you cannot use it."
        ))
    }
}

fn first(rows: &[Vec<Option<String>>]) -> Option<&str> {
    rows.first()?.first()?.as_deref()
}

fn mysql_state(autocommit: Option<&str>, active: Option<&str>) -> Transaction {
    match (autocommit, active) {
        (Some("0"), _) => Transaction::Open,
        (_, Some("0")) => Transaction::None,
        (_, Some(_)) => Transaction::Open,
        _ => Transaction::Unknown,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mysql_autocommit_off_is_always_open() {
        assert_eq!(mysql_state(Some("0"), Some("0")), Transaction::Open);
        assert_eq!(mysql_state(Some("1"), Some("0")), Transaction::None);
        assert_eq!(mysql_state(Some("1"), Some("1")), Transaction::Open);
        assert_eq!(mysql_state(Some("1"), None), Transaction::Unknown);
    }
}
