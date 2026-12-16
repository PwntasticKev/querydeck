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

const PG_ABORTED: &str = "current transaction is aborted";

// In PostgreSQL, statement_timestamp() equals now() only during the first
// statement of a transaction, so a separate probe differs from now() exactly
// when an earlier statement opened the block.
const PG_PROBE: &str = "SELECT now() <> statement_timestamp()";

// A session with autocommit off is always inside a transaction. Otherwise a
// transaction holds its table metadata locks until it ends, while autocommit
// statements release theirs, including this probe's own. Unlike
// information_schema.innodb_trx, this view is not cached between reads.
const MYSQL_PROBE: &str = "SELECT @@autocommit, (SELECT count(*) FROM performance_schema.metadata_locks WHERE owner_thread_id = (SELECT thread_id FROM performance_schema.threads WHERE processlist_id = connection_id()) AND lock_duration = 'TRANSACTION' AND object_type = 'TABLE' AND object_schema NOT IN ('performance_schema', 'information_schema', 'mysql', 'sys'))";
// MariaDB reports the state directly. Its performance schema is off by default.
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
                for probe in [MYSQL_PROBE, MARIADB_PROBE] {
                    if let Ok(grid) = self.query(probe) {
                        let row = grid.rows.first().ok_or("No transaction state")?;
                        return Ok(mysql_state(row[0].as_deref(), row[1].as_deref()));
                    }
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
