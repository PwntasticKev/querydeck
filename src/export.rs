//! Table and query export to a file, one streamed SELECT per export.
//!
//! Rows go straight from the connection into a temporary file beside the
//! destination. The file is synced and renamed over the destination only
//! after every row is written, so a failed, cancelled or interrupted export
//! never touches an existing file or leaves a partial one behind.
//!
//! A table export selects a validated target with the same filter and sort
//! rules as table browsing (`browse::Browse::plan`). A query export runs a
//! SELECT a second time, so it must be one statement that returns columns,
//! and the database itself is asked to refuse writes while it runs:
//! - SQLite reports whether the prepared statement is read only.
//! - PostgreSQL runs it in a READ ONLY transaction, or in a READ ONLY
//!   savepoint when a transaction is already open. Table exports do the same,
//!   so a cancel or an error cannot abort the open transaction.
//! - MySQL makes the session read only for that statement. That setting has no
//!   effect inside an open transaction and MySQL has no equivalent of the
//!   PostgreSQL savepoint, so there the export is refused. QueryDeck cannot
//!   always see an open transaction, so the server is asked every time.
//!
//! `export_format` describes how values are written.
use crate::browse::Dialect;
use crate::export_format::{Cell, Format, Insert, Kind, Writer, write_error};
use crate::server::Server;
use crate::{Database, Result, browse, err, quote, session::Transaction};
use rusqlite::{Connection, types::ValueRef};
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tokio_postgres::{SimpleQueryMessage, types::Type};

const BUFFER_BYTES: usize = 64 * 1024;
const PROGRESS_EVERY: Duration = Duration::from_millis(200);
const STALE: &str = "The active schema changed. Refresh the table before exporting.";
const MISSING: &str = "This table no longer exists. Refresh the table list.";
const BAD_PATH: &str = "Choose a file name in an existing folder.";
const NOT_A_READ: &str = "Only a single plain SELECT can run again for a full export.";
const PG_FAILED: &str = "Roll back the failed transaction before exporting.";
const MYSQL_OPEN: &str = "Commit or roll back the open transaction first. MySQL cannot limit a repeated query to reading inside one.";
/// Without SESSION this covers only the next transaction. MySQL rejects it
/// with error 1568 inside an active one, even one that has not touched a table
/// or that performance_schema does not let QueryDeck see, and leaves that
/// transaction alone.
const MYSQL_ASK: &str = "SET TRANSACTION READ ONLY";
const MYSQL_ACTIVE: &str = "ERROR 1568 ";
/// Used when a query's rows have no verified source table.
const UNNAMED: &str = "table_name";
/// The message SQLite itself gives for an interrupted statement.
const STOPPED: &str = "interrupted";

static SEQUENCE: AtomicU64 = AtomicU64::new(0);
/// Temporary files being written now, for `shutdown`.
static ACTIVE: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

fn active() -> MutexGuard<'static, Vec<PathBuf>> {
    ACTIVE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Removes the temporary files of exports that are still running. Quitting
/// ends the process without unwinding the connection threads.
pub fn shutdown() {
    for path in active().drain(..) {
        remove(&path);
    }
}

fn remove(path: &Path) {
    match fs::remove_file(path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => {
            eprintln!("Cannot remove {}: {e}", path.display())
        }
        _ => {}
    }
}

/// What to export, as the page asks for it. The destination is not part of
/// this: it only ever comes from the host's save dialog.
pub(crate) enum Source {
    Table {
        table: String,
        target: String,
        browse: Option<browse::Browse>,
    },
    Query {
        sql: String,
        /// The table a simple SELECT reads, to name it in SQL INSERT.
        source: Option<String>,
    },
}

/// How a running export talks to the rest of the app.
pub(crate) struct Watch<'a> {
    pub(crate) progress: &'a dyn Fn(u64),
    pub(crate) stopped: &'a dyn Fn() -> bool,
}

/// The destination with the format's extension. A different or missing one
/// gets it appended rather than replaced, so `report.exe` becomes
/// `report.exe.csv` and is never written as an executable name.
fn destination(path: &Path, format: Format) -> Result<PathBuf> {
    let name = path.file_name().filter(|n| !n.is_empty()).ok_or(BAD_PATH)?;
    if !path.is_absolute() {
        return Err(BAD_PATH.into());
    }
    if has_extension(path, format) {
        return Ok(path.to_path_buf());
    }
    let mut renamed = name.to_os_string();
    renamed.push(".");
    renamed.push(format.extension());
    Ok(path.with_file_name(renamed))
}

pub fn has_extension(path: &Path, format: Format) -> bool {
    path.extension()
        .is_some_and(|e| e.eq_ignore_ascii_case(format.extension()))
}

/// Feeds rows to the writer, reports progress and notices a cancel.
struct Sink<'a, W> {
    writer: Writer<W>,
    watch: &'a Watch<'a>,
    reported: Instant,
}

impl<W: Write> Sink<'_, W> {
    fn row(&mut self, cells: &[Cell<'_>]) -> Result<()> {
        if (self.watch.stopped)() {
            return Err(STOPPED.into());
        }
        self.writer.row(cells)?;
        if self.reported.elapsed() >= PROGRESS_EVERY {
            (self.watch.progress)(self.writer.rows);
            self.reported = Instant::now();
        }
        Ok(())
    }
}

pub(crate) fn sqlite_cell(value: ValueRef<'_>) -> Cell<'_> {
    match value {
        ValueRef::Null => Cell::Null,
        ValueRef::Integer(n) => Cell::Integer(n.to_string().into()),
        ValueRef::Real(n) => Cell::Real(n),
        ValueRef::Text(bytes) => match std::str::from_utf8(bytes) {
            Ok(text) => Cell::Text(text.into()),
            Err(_) => Cell::Broken(bytes),
        },
        ValueRef::Blob(bytes) => Cell::Binary(bytes.into()),
    }
}

fn stream_sqlite(conn: &Connection, sql: &str, sink: &mut Sink<'_, impl Write>) -> Result<()> {
    let mut stmt = conn.prepare(sql).map_err(err)?;
    let names = stmt
        .column_names()
        .into_iter()
        .map(String::from)
        .collect::<Vec<_>>();
    sink.writer.begin(&names)?;
    let mut rows = stmt.query([]).map_err(err)?;
    while let Some(row) = rows.next().map_err(err)? {
        let cells = (0..names.len())
            .map(|i| row.get_ref(i).map(sqlite_cell))
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(err)?;
        sink.row(&cells)?;
    }
    Ok(())
}

fn pg_kind(ty: &Type) -> Kind {
    match *ty {
        Type::BOOL => Kind::Bool,
        Type::INT2 | Type::INT4 | Type::INT8 | Type::OID => Kind::Integer,
        Type::NUMERIC => Kind::Decimal,
        Type::FLOAT4 | Type::FLOAT8 => Kind::Float,
        Type::BYTEA => Kind::Binary,
        _ => Kind::Text,
    }
}

/// The bytes behind either text form of a bytea value (`bytea_output`).
fn pg_bytes(text: &str) -> Option<Vec<u8>> {
    let raw = text.as_bytes();
    if let Some(hex) = raw.strip_prefix(b"\\x") {
        let digit = |b: u8| char::from(b).to_digit(16);
        return hex
            .chunks(2)
            .map(|pair| match pair {
                [high, low] => u8::try_from(digit(*high)? * 16 + digit(*low)?).ok(),
                _ => None,
            })
            .collect();
    }
    let mut bytes = Vec::with_capacity(raw.len());
    let mut rest = raw;
    loop {
        rest = match rest {
            [] => return Some(bytes),
            [b'\\', b'\\', rest @ ..] => {
                bytes.push(b'\\');
                rest
            }
            [
                b'\\',
                a @ b'0'..=b'3',
                b @ b'0'..=b'7',
                c @ b'0'..=b'7',
                rest @ ..,
            ] => {
                bytes.push((a - b'0') * 64 + (b - b'0') * 8 + (c - b'0'));
                rest
            }
            [b'\\', ..] => return None,
            [byte, rest @ ..] => {
                bytes.push(*byte);
                rest
            }
        };
    }
}

fn pg_cell(text: Option<&str>, kind: Kind) -> Result<Cell<'_>> {
    let Some(text) = text else {
        return Ok(Cell::Null);
    };
    Ok(match kind {
        Kind::Text => Cell::Text(text.into()),
        Kind::Integer => Cell::Integer(text.into()),
        Kind::Decimal => Cell::Decimal(text),
        Kind::Float => Cell::Float(text),
        Kind::Bool => Cell::Bool(text == "t"),
        Kind::Binary => Cell::Binary(
            pg_bytes(text)
                .ok_or("The server returned a binary value QueryDeck cannot read.")?
                .into(),
        ),
    })
}

/// The session must drain the whole result to stay usable, so after an error
/// the remaining rows are read and discarded, and the error returned. A
/// cancel also asks the server to stop, which ends the result early.
fn stream_postgres(
    session: &mut crate::pg_stream::PgSession,
    sql: &str,
    kinds: &[Kind],
    sink: &mut Sink<'_, impl Write>,
) -> Result<()> {
    let mut result = Ok(());
    session.simple_query(sql, |message| {
        if result.is_err() {
            return;
        }
        result = match message {
            SimpleQueryMessage::RowDescription(columns) => {
                let names = columns
                    .iter()
                    .map(|c| c.name().to_owned())
                    .collect::<Vec<_>>();
                sink.writer.begin(&names)
            }
            SimpleQueryMessage::Row(row) => (0..row.len())
                .map(|i| pg_cell(row.get(i), kinds.get(i).copied().unwrap_or(Kind::Text)))
                .collect::<Result<Vec<_>>>()
                .and_then(|cells| sink.row(&cells)),
            _ => Ok(()),
        };
    })?;
    result
}

/// Character set 63 is `binary`: the column holds bytes, not text.
const MYSQL_BINARY: u16 = 63;

fn mysql_kind(column: &mysql::Column) -> Kind {
    use mysql::consts::ColumnType::*;
    match column.column_type() {
        MYSQL_TYPE_TINY | MYSQL_TYPE_SHORT | MYSQL_TYPE_INT24 | MYSQL_TYPE_LONG
        | MYSQL_TYPE_LONGLONG | MYSQL_TYPE_YEAR => Kind::Integer,
        MYSQL_TYPE_DECIMAL | MYSQL_TYPE_NEWDECIMAL => Kind::Decimal,
        MYSQL_TYPE_FLOAT | MYSQL_TYPE_DOUBLE => Kind::Float,
        MYSQL_TYPE_BIT | MYSQL_TYPE_GEOMETRY | MYSQL_TYPE_VECTOR => Kind::Binary,
        MYSQL_TYPE_VARCHAR
        | MYSQL_TYPE_VAR_STRING
        | MYSQL_TYPE_STRING
        | MYSQL_TYPE_TINY_BLOB
        | MYSQL_TYPE_BLOB
        | MYSQL_TYPE_MEDIUM_BLOB
        | MYSQL_TYPE_LONG_BLOB
            if column.character_set() == MYSQL_BINARY =>
        {
            Kind::Binary
        }
        _ => Kind::Text,
    }
}

fn mysql_cell(value: &mysql::Value, kind: Kind) -> Cell<'_> {
    let bytes = match value {
        mysql::Value::NULL => return Cell::Null,
        mysql::Value::Bytes(bytes) => bytes,
        // The text protocol only sends bytes.
        other => return Cell::Text(other.as_sql(false).into()),
    };
    let Ok(text) = std::str::from_utf8(bytes) else {
        return Cell::Binary(bytes.into());
    };
    match kind {
        Kind::Binary => Cell::Binary(bytes.into()),
        Kind::Integer => Cell::Integer(text.into()),
        Kind::Decimal => Cell::Decimal(text),
        Kind::Float => Cell::Float(text),
        Kind::Text | Kind::Bool => Cell::Text(text.into()),
    }
}

fn stream_mysql(conn: &mut mysql::Conn, sql: &str, sink: &mut Sink<'_, impl Write>) -> Result<()> {
    use crate::server::mysql_error;
    use mysql::prelude::Queryable;
    let mut result = conn.query_iter(sql).map_err(mysql_error)?;
    let set = result.iter().ok_or(NOT_A_READ)?;
    let columns = set.columns();
    let names = columns
        .as_ref()
        .iter()
        .map(|c| c.name_str().into_owned())
        .collect::<Vec<_>>();
    let kinds = columns.as_ref().iter().map(mysql_kind).collect::<Vec<_>>();
    sink.writer.begin(&names)?;
    let mut outcome = Ok(());
    for row in set {
        // Keep reading after an error so a cancel is seen as the server's
        // own reply, and the session stays in step.
        let values = row.map_err(mysql_error)?.unwrap();
        if outcome.is_ok() {
            let cells = values
                .iter()
                .zip(&kinds)
                .map(|(value, kind)| mysql_cell(value, *kind))
                .collect::<Vec<_>>();
            outcome = sink.row(&cells);
        }
    }
    outcome
}

/// A uniquely named file beside the destination, removed when dropped. After
/// a successful rename the path no longer exists and removal is a no-op.
struct Temporary {
    path: PathBuf,
}

impl Temporary {
    fn create(destination: &Path) -> Result<(Self, File)> {
        let folder = destination.parent().ok_or(BAD_PATH)?;
        if !folder.is_dir() {
            return Err(BAD_PATH.into());
        }
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or_default();
        let name = format!(
            ".querydeck-export-{}-{nanos}-{}.tmp",
            std::process::id(),
            SEQUENCE.fetch_add(1, Ordering::Relaxed)
        );
        let path = folder.join(name);
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(write_error)?;
        active().push(path.clone());
        Ok((Self { path }, file))
    }

    fn persist(self, destination: &Path) -> Result<()> {
        fs::rename(&self.path, destination).map_err(write_error)
    }
}

impl Drop for Temporary {
    fn drop(&mut self) {
        remove(&self.path);
        active().retain(|path| *path != self.path);
    }
}

/// A complete export that has not replaced its destination yet, so a cancel
/// that arrives at the last moment can still discard it.
pub(crate) struct Staged {
    temporary: Temporary,
    destination: PathBuf,
    rows: u64,
}

impl Staged {
    pub(crate) fn commit(self) -> Result<u64> {
        self.temporary.persist(&self.destination)?;
        Ok(self.rows)
    }
}

/// One SELECT, ready to stream.
struct Job {
    sql: String,
    insert: Option<Insert>,
    /// Server column kinds. Empty means every column is written as text.
    kinds: Vec<Kind>,
}

/// `sql` without its closing semicolon, if it starts like a read. The engine
/// decides whether it really is one.
fn single_select(sql: &str) -> Result<&str> {
    let sql = sql.trim();
    let sql = sql.strip_suffix(';').unwrap_or(sql).trim_end();
    let word = sql
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .next()
        .unwrap_or_default();
    if word.eq_ignore_ascii_case("select") && !sql.contains('\0') {
        Ok(sql)
    } else {
        Err(NOT_A_READ.into())
    }
}

impl Database {
    /// Builds the single export `SELECT` for `table`, checked against the
    /// `target` the page was read from and the page's filter and sort.
    fn table_job(
        &mut self,
        table: &str,
        target: &str,
        browse: Option<&browse::Browse>,
        format: Format,
    ) -> Result<Job> {
        let dialect = self.dialect();
        let (name, fields) = self.page_source(table)?;
        if name != target {
            return Err(STALE.into());
        }
        if fields.rows.is_empty() {
            return Err(MISSING.into());
        }
        // A temporary MySQL table can shadow even a schema-qualified name.
        self.verify_mysql_base(&name)?;
        let keys = fields
            .rows
            .iter()
            .filter(|r| r[2].as_deref() == Some("1"))
            .filter_map(|r| r[0].as_deref())
            .collect::<Vec<_>>();
        let plan = match browse {
            Some(browse) => browse.plan(&name, dialect, &fields, &keys)?,
            None => None,
        };
        let (filter, order) = match plan {
            Some(plan) => (plan.filter, plan.order),
            None => (None, browse::order_by(dialect, None, &keys)),
        };
        let filter = filter.map(|f| format!(" WHERE {f}")).unwrap_or_default();
        let (columns, insert) = if format == Format::Insert {
            // Name only the columns a replay may write, so generated ones are
            // computed again.
            let writable = self.writable_columns(table)?;
            let columns = writable
                .names
                .iter()
                .map(|name| dialect.ident(name))
                .collect::<Vec<_>>()
                .join(", ");
            let insert = Insert {
                table: self.insert_target(table, &name),
                override_identity: writable.identity,
                skip: HashSet::new(),
            };
            (columns, Some(insert))
        } else {
            ("*".into(), None)
        };
        let sql = format!("SELECT {columns} FROM {name}{filter} {order}");
        Ok(Job {
            sql: sql.trim_end().to_owned(),
            insert,
            kinds: Vec::new(),
        })
    }

    /// MySQL names the table alone, like its own dumps, so replaying the file
    /// in another database cannot write back to this one.
    fn insert_target(&self, table: &str, qualified: &str) -> String {
        match self.dialect() {
            Dialect::Mysql => quote(table, '`'),
            _ => qualified.to_owned(),
        }
    }

    fn query_job(&mut self, sql: &str, source: Option<&str>, format: Format) -> Result<Job> {
        let sql = single_select(sql)?;
        let labels = self.read_labels(sql)?;
        let insert = (format == Format::Insert).then(|| {
            source
                .and_then(|table| self.insert_source(table, &labels).ok())
                .unwrap_or_else(|| Insert {
                    table: UNNAMED.into(),
                    override_identity: false,
                    skip: HashSet::new(),
                })
        });
        Ok(Job {
            sql: sql.to_owned(),
            insert,
            kinds: Vec::new(),
        })
    }

    fn insert_source(&mut self, table: &str, labels: &[String]) -> Result<Insert> {
        let (target, _) = self.result_source(table, labels)?;
        let writable = self.writable_columns(table)?;
        Ok(Insert {
            table: self.insert_target(table, &target),
            override_identity: writable.identity,
            skip: labels
                .iter()
                .filter(|label| !writable.names.contains(label))
                .cloned()
                .collect(),
        })
    }

    /// The column names of one statement, without running it. Preparing also
    /// makes the server refuse a second statement, and a statement that
    /// writes its result somewhere returns no columns.
    fn read_labels(&mut self, sql: &str) -> Result<Vec<String>> {
        use mysql::prelude::Queryable;
        let labels: Vec<String> = match self {
            Self::Local(conn) => {
                let mut batch = rusqlite::Batch::new(conn, sql);
                let first = fallible_iterator::FallibleIterator::next(&mut batch)
                    .map_err(err)?
                    .ok_or(NOT_A_READ)?;
                let second = fallible_iterator::FallibleIterator::next(&mut batch);
                if !first.readonly() || !matches!(second, Ok(None)) {
                    return Err(NOT_A_READ.into());
                }
                first.column_names().into_iter().map(String::from).collect()
            }
            Self::Remote(server, _) => match server.as_mut() {
                Server::Postgres(session) => session
                    .describe(sql)?
                    .into_iter()
                    .map(|(name, _)| name)
                    .collect(),
                Server::Mysql(session) => {
                    let stmt = session.conn.prep(sql).map_err(err)?;
                    let labels = stmt
                        .columns()
                        .iter()
                        .map(|c| c.name_str().into_owned())
                        .collect();
                    session.conn.close(stmt).map_err(err)?;
                    labels
                }
            },
        };
        if labels.is_empty() {
            return Err(NOT_A_READ.into());
        }
        Ok(labels)
    }

    /// Runs `work` where the database refuses writes, then puts the session
    /// back as it was, including after an error.
    fn read_only<T>(
        &mut self,
        query: bool,
        work: impl FnOnce(&mut Self) -> Result<T>,
    ) -> Result<T> {
        let (begin, end): (&[&str], _) = match self.dialect() {
            Dialect::Sqlite => return work(self),
            Dialect::Mysql if !query => return work(self),
            Dialect::Mysql => {
                // With autocommit off the export would itself open a read-only
                // transaction and leave it behind, which MYSQL_ASK allows.
                if self.transaction()? == Transaction::Open {
                    return Err(MYSQL_OPEN.into());
                }
                let current = self.query(
                    "SHOW SESSION VARIABLES WHERE variable_name IN ('transaction_read_only', 'tx_read_only')",
                )?;
                if current
                    .rows
                    .iter()
                    .any(|row| row[1].as_deref() == Some("ON"))
                {
                    // The open transaction can still be a writable one.
                    (&[MYSQL_ASK], None)
                } else {
                    // Outside a transaction the last statement also clears
                    // what MYSQL_ASK set.
                    (
                        &[MYSQL_ASK, "SET SESSION TRANSACTION READ ONLY"],
                        Some("SET SESSION TRANSACTION READ WRITE"),
                    )
                }
            }
            Dialect::Postgres => match self.transaction()? {
                Transaction::None => (&["BEGIN READ ONLY"], Some("ROLLBACK")),
                Transaction::Open => (
                    &["SAVEPOINT querydeck_export; SET TRANSACTION READ ONLY"],
                    Some(
                        "ROLLBACK TO SAVEPOINT querydeck_export; RELEASE SAVEPOINT querydeck_export",
                    ),
                ),
                _ => return Err(PG_FAILED.into()),
            },
        };
        // Restore after a failed start too: half of it may have applied.
        let started = begin
            .iter()
            .try_for_each(|sql| self.query(sql).map(|_| ()))
            .map_err(|e| {
                if e.contains(MYSQL_ACTIVE) {
                    MYSQL_OPEN.into()
                } else {
                    e
                }
            });
        let result = started.and_then(|()| work(self));
        // A cancel sent just as the rows ran out can land here instead.
        let restored = match end {
            Some(end) => self.query(end).or_else(|_| self.query(end)).map(|_| ()),
            None => Ok(()),
        };
        let value = result?;
        restored?;
        Ok(value)
    }

    fn stream(&mut self, job: &Job, sink: &mut Sink<'_, impl Write>) -> Result<()> {
        match self {
            Self::Local(conn) => stream_sqlite(conn, &job.sql, sink),
            Self::Remote(server, _) => match server.as_mut() {
                Server::Postgres(session) => stream_postgres(session, &job.sql, &job.kinds, sink),
                Server::Mysql(session) => stream_mysql(&mut session.conn, &job.sql, sink),
            },
        }
    }

    fn write(
        &mut self,
        source: &Source,
        format: Format,
        out: BufWriter<File>,
        watch: &Watch<'_>,
    ) -> Result<(BufWriter<File>, u64)> {
        let mut job = match source {
            Source::Table {
                table,
                target,
                browse,
            } => self.table_job(table, target, browse.as_ref(), format)?,
            Source::Query { sql, source } => self.query_job(sql, source.as_deref(), format)?,
        };
        // CSV shows PostgreSQL's own text for every type.
        if format != Format::Csv
            && let Self::Remote(server, _) = self
            && let Server::Postgres(session) = server.as_mut()
        {
            job.kinds = session
                .describe(&job.sql)?
                .iter()
                .map(|(_, ty)| pg_kind(ty))
                .collect();
        }
        let mut sink = Sink {
            writer: Writer::new(out, format, self.dialect(), job.insert.take()),
            watch,
            reported: Instant::now(),
        };
        self.stream(&job, &mut sink)?;
        sink.writer.finish()
    }

    /// Writes every row of `source` to a temporary file beside `path`, which
    /// gets the format's extension if it lacks one. Nothing at the
    /// destination changes until the caller commits the result.
    pub(crate) fn export(
        &mut self,
        source: &Source,
        format: Format,
        path: &Path,
        watch: &Watch<'_>,
    ) -> Result<Staged> {
        let destination = destination(path, format)?;
        if destination.is_dir() {
            return Err(BAD_PATH.into());
        }
        let (temporary, file) = Temporary::create(&destination)?;
        let out = BufWriter::with_capacity(BUFFER_BYTES, file);
        let query = matches!(source, Source::Query { .. });
        let (out, rows) = self.read_only(query, |db| db.write(source, format, out, watch))?;
        let file = out.into_inner().map_err(|e| write_error(e.into_error()))?;
        file.sync_all().map_err(write_error)?;
        drop(file);
        Ok(Staged {
            temporary,
            destination,
            rows,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    const BOM: &[u8] = b"\xEF\xBB\xBF";

    const TARGET: &str = "\"main\".\"t\"";

    struct Folder(PathBuf);

    impl Folder {
        fn new(label: &str) -> Self {
            let path = std::env::temp_dir().join(format!(
                "querydeck-export-test-{}-{label}-{}",
                std::process::id(),
                SEQUENCE.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn entries(&self) -> Vec<String> {
            let mut names = fs::read_dir(&self.0)
                .unwrap()
                .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                .collect::<Vec<_>>();
            names.sort();
            names
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn database() -> Database {
        let mut db = Database::connect(":memory:").unwrap();
        db.query(
            "CREATE TABLE t(id INTEGER PRIMARY KEY, name TEXT, note TEXT);
             INSERT INTO t VALUES
               (2,'b','say \"hi\"'),
               (1,'a',NULL),
               (3,'c',''),
               (4,'d','=1+2'),
               (5,'e','-7.5'),
               (6,'f','line1
line2'),
               (7,'g','東京 · é'),
               (8,'h','@SUM(A1)'),
               (9,'i','-cmd');",
        )
        .unwrap();
        db
    }

    fn read(path: &Path) -> String {
        let bytes = fs::read(path).unwrap();
        assert!(bytes.starts_with(BOM), "missing byte order mark");
        String::from_utf8(bytes[BOM.len()..].to_vec()).unwrap()
    }

    fn browse(value: serde_json::Value) -> browse::Browse {
        serde_json::from_value(value).unwrap()
    }

    fn quiet<T>(work: impl FnOnce(&Watch<'_>) -> T) -> T {
        work(&Watch {
            progress: &|_| {},
            stopped: &|| false,
        })
    }

    fn save(db: &mut Database, source: Source, format: Format, path: &Path) -> Result<u64> {
        quiet(|watch| db.export(&source, format, path, watch))?.commit()
    }

    fn table(name: &str, target: &str, browse: Option<&browse::Browse>) -> Source {
        Source::Table {
            table: name.into(),
            target: target.into(),
            browse: browse.cloned(),
        }
    }

    fn query(sql: &str, source: Option<&str>) -> Source {
        Source::Query {
            sql: sql.into(),
            source: source.map(String::from),
        }
    }

    fn export_csv(
        db: &mut Database,
        name: &str,
        target: &str,
        browse: Option<&browse::Browse>,
        path: &Path,
    ) -> Result<u64> {
        save(db, table(name, target, browse), Format::Csv, path)
    }

    #[test]
    fn csv_extension_is_ensured_without_replacing_names() {
        let base = std::env::temp_dir();
        let check = |name: &str, expected: &str| {
            assert_eq!(
                destination(&base.join(name), Format::Csv).unwrap(),
                base.join(expected)
            );
        };
        check("out.csv", "out.csv");
        check("out.CSV", "out.CSV");
        check("out", "out.csv");
        check("run.exe", "run.exe.csv");
        check("rows.v2", "rows.v2.csv");
        assert!(destination(Path::new("relative.csv"), Format::Csv).is_err());
        assert!(destination(Path::new("/"), Format::Csv).is_err());
    }

    #[test]
    fn exports_every_row_in_key_order() {
        let folder = Folder::new("all");
        let path = folder.0.join("out.csv");
        let mut db = database();
        assert_eq!(export_csv(&mut db, "t", TARGET, None, &path).unwrap(), 9);
        assert_eq!(
            read(&path),
            concat!(
                "\"id\",\"name\",\"note\"\r\n",
                "\"1\",\"a\",\r\n",
                "\"2\",\"b\",\"say \"\"hi\"\"\"\r\n",
                "\"3\",\"c\",\"\"\r\n",
                "\"4\",\"d\",\"'=1+2\"\r\n",
                "\"5\",\"e\",\"-7.5\"\r\n",
                "\"6\",\"f\",\"line1\nline2\"\r\n",
                "\"7\",\"g\",\"東京 · é\"\r\n",
                "\"8\",\"h\",\"'@SUM(A1)\"\r\n",
                "\"9\",\"i\",\"'-cmd\"\r\n",
            )
        );
        assert_eq!(folder.entries(), ["out.csv"]);
    }

    #[test]
    fn exports_more_rows_than_the_grid_limit() {
        let folder = Folder::new("large");
        let path = folder.0.join("big");
        let mut db = Database::connect(":memory:").unwrap();
        db.query(
            "CREATE TABLE t(id INTEGER PRIMARY KEY);
             WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<2500)
             INSERT INTO t SELECT i FROM n;",
        )
        .unwrap();
        assert_eq!(export_csv(&mut db, "t", TARGET, None, &path).unwrap(), 2500);
        let text = read(&folder.0.join("big.csv"));
        assert_eq!(text.lines().count(), 2501);
        assert!(text.ends_with("\"2500\"\r\n"));
        assert_eq!(folder.entries(), ["big.csv"]);
    }

    #[test]
    fn applies_the_page_filter_and_sort() {
        let folder = Folder::new("browse");
        let path = folder.0.join("out.csv");
        let mut db = database();
        let view = browse(json!({
            "target": TARGET,
            "filter": {"column": "note", "op": "notnull"},
            "sort": {"column": "name", "desc": true}
        }));
        assert_eq!(
            export_csv(&mut db, "t", TARGET, Some(&view), &path).unwrap(),
            8
        );
        let text = read(&path);
        let ids = text
            .lines()
            .skip(1)
            .filter_map(|l| l.split(',').next())
            .filter(|id| id.starts_with("\"") && id.len() == 3)
            .collect::<Vec<_>>();
        assert_eq!(
            ids,
            [
                "\"9\"", "\"8\"", "\"7\"", "\"6\"", "\"5\"", "\"4\"", "\"3\"", "\"2\""
            ]
        );
        let contains = browse(json!({
            "target": TARGET,
            "filter": {"column": "note", "op": "contains", "value": "'); DROP TABLE t; --"}
        }));
        assert_eq!(
            export_csv(&mut db, "t", TARGET, Some(&contains), &path).unwrap(),
            0
        );
        assert_eq!(read(&path), "\"id\",\"name\",\"note\"\r\n");
        assert_eq!(
            db.query("SELECT count(*) FROM t").unwrap().rows[0][0].as_deref(),
            Some("9")
        );
    }

    #[test]
    fn stale_targets_and_unknown_columns_write_nothing() {
        let folder = Folder::new("stale");
        let path = folder.0.join("out.csv");
        let mut db = database();
        let stale = export_csv(&mut db, "t", "\"main\".\"other\"", None, &path);
        assert_eq!(stale.err().as_deref(), Some(STALE));
        let mismatched = browse(json!({"target": "\"main\".\"u\""}));
        assert!(export_csv(&mut db, "t", TARGET, Some(&mismatched), &path).is_err());
        let unknown = browse(json!({
            "target": TARGET,
            "sort": {"column": "id) ; DROP TABLE t; --", "desc": false}
        }));
        assert!(export_csv(&mut db, "t", TARGET, Some(&unknown), &path).is_err());
        let missing = export_csv(&mut db, "gone", "\"main\".\"gone\"", None, &path);
        assert_eq!(missing.err().as_deref(), Some(MISSING));
        assert!(folder.entries().is_empty());
    }

    #[test]
    fn failed_export_keeps_the_previous_file_and_removes_the_temporary() {
        let folder = Folder::new("fail");
        let path = folder.0.join("out.csv");
        fs::write(&path, "previous").unwrap();
        let mut db = database();
        // abs() of the smallest integer raises "integer overflow" at id 3,
        // after earlier rows were already streamed to the temporary file.
        db.query("CREATE VIEW v AS SELECT id, abs((2 - id) - 9223372036854775807) AS x FROM t")
            .unwrap();
        let failed = export_csv(&mut db, "v", "\"main\".\"v\"", None, &path);
        assert!(failed.is_err(), "{failed:?}");
        assert_eq!(fs::read_to_string(&path).unwrap(), "previous");
        assert_eq!(folder.entries(), ["out.csv"]);
    }

    #[test]
    fn replaces_an_existing_file_and_rejects_folders() {
        let folder = Folder::new("replace");
        let path = folder.0.join("out.csv");
        fs::write(&path, "old contents that are longer than the export").unwrap();
        let mut db = Database::connect(":memory:").unwrap();
        db.query("CREATE TABLE t(id INTEGER PRIMARY KEY); INSERT INTO t VALUES (1);")
            .unwrap();
        assert_eq!(export_csv(&mut db, "t", TARGET, None, &path).unwrap(), 1);
        assert_eq!(read(&path), "\"id\"\r\n\"1\"\r\n");
        let directory = folder.0.join("dir.csv");
        fs::create_dir(&directory).unwrap();
        assert_eq!(
            export_csv(&mut db, "t", TARGET, None, &directory)
                .err()
                .as_deref(),
            Some(BAD_PATH)
        );
        let nowhere = folder.0.join("missing").join("out.csv");
        assert_eq!(
            export_csv(&mut db, "t", TARGET, None, &nowhere)
                .err()
                .as_deref(),
            Some(BAD_PATH)
        );
        assert_eq!(folder.entries(), ["dir.csv", "out.csv"]);
    }

    /// One row of every storage class, including text that is not UTF-8.
    const VALUES: &str = "CREATE TABLE v(id INTEGER PRIMARY KEY, big, real, body, raw, twice INTEGER GENERATED ALWAYS AS (id*2) STORED);
        INSERT INTO v VALUES
          (1, 9223372036854775807, 0.1, '', X'00ff27'),
          (2, -9007199254740991, 9e999, NULL, X''),
          (3, 9007199254740992, 1.0, 'o''k \\ \"q\" 東京' || char(10,13,0), CAST(X'61ff' AS TEXT));";

    #[test]
    fn json_and_ndjson_hold_the_same_exact_values() {
        let folder = Folder::new("json");
        let mut db = Database::connect(":memory:").unwrap();
        db.query(VALUES).unwrap();
        let target = "\"main\".\"v\"";
        let path = folder.0.join("v.json");
        assert_eq!(
            save(&mut db, table("v", target, None), Format::Json, &path),
            Ok(3)
        );
        let array: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        let expected = json!([
            {"id":1,"big":"9223372036854775807","real":0.1,"body":"","raw":"\\x00ff27","twice":2},
            {"id":2,"big":-9007199254740991i64,"real":"Infinity","body":null,"raw":"\\x","twice":4},
            {"id":3,"big":"9007199254740992","real":1.0,"body":"o'k \\ \"q\" 東京\n\r\0","raw":"\\x61ff","twice":6}
        ]);
        assert_eq!(array, expected);
        let path = folder.0.join("v.ndjson");
        save(&mut db, table("v", target, None), Format::Ndjson, &path).unwrap();
        let lines = fs::read_to_string(&path)
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(Value::Array(lines), expected);
    }

    #[test]
    fn insert_replays_to_identical_rows() {
        let folder = Folder::new("insert");
        let path = folder.0.join("v.sql");
        let mut db = Database::connect(":memory:").unwrap();
        db.query(VALUES).unwrap();
        let snapshot = "SELECT id, quote(big), quote(real), typeof(body), hex(body), typeof(raw), hex(raw), twice FROM v ORDER BY id";
        let before = db.query(snapshot).unwrap().rows;
        for source in [
            table("v", "\"main\".\"v\"", None),
            query("select * from v;", Some("v")),
        ] {
            assert_eq!(save(&mut db, source, Format::Insert, &path), Ok(3));
            let script = fs::read_to_string(&path).unwrap();
            assert!(!script.contains("twice"), "{script}");
            db.query("DELETE FROM v").unwrap();
            db.query(&script).unwrap();
            assert_eq!(db.query(snapshot).unwrap().rows, before);
        }
    }

    #[test]
    fn a_query_without_a_verified_table_inserts_into_a_placeholder() {
        let folder = Folder::new("unnamed");
        let path = folder.0.join("q.sql");
        let mut db = database();
        // The primary key is missing, so the table cannot be verified.
        let named = query("select name from t where id = 1", Some("t"));
        assert_eq!(save(&mut db, named, Format::Insert, &path), Ok(1));
        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            "INSERT INTO table_name (\"name\") VALUES ('a');\n"
        );
        let repeated = query("select id, id from t", None);
        let refused = save(&mut db, repeated, Format::Insert, &path);
        assert!(refused.unwrap_err().contains("alias"));
    }

    #[test]
    fn a_query_export_passes_the_grid_limit() {
        let folder = Folder::new("query");
        let path = folder.0.join("q.csv");
        let mut db = database();
        let sql = "SELECT a.id, b.name FROM t a, t b, t c, t d order by a.id";
        assert_eq!(
            save(&mut db, query(sql, None), Format::Csv, &path),
            Ok(6561)
        );
        assert_eq!(read(&path).matches("\r\n").count(), 6562);
    }

    #[test]
    fn a_query_export_never_repeats_a_write() {
        let folder = Folder::new("writes");
        let path = folder.0.join("q.csv");
        let mut db = database();
        for sql in [
            "",
            "DELETE FROM t",
            "DELETE FROM t RETURNING *",
            "INSERT INTO t(name) VALUES ('x') RETURNING id",
            "WITH x AS (SELECT 1) DELETE FROM t RETURNING *",
            "PRAGMA user_version = 7",
            "select 1; delete from t",
            "select 1; select 2",
            "select 1;;delete from t",
            "selection",
        ] {
            let refused = save(&mut db, query(sql, None), Format::Csv, &path);
            assert!(refused.is_err(), "{sql}");
        }
        let grid = db.query("SELECT count(*) FROM t").unwrap();
        assert_eq!(grid.rows[0][0].as_deref(), Some("9"));
        assert!(folder.entries().is_empty());
    }

    #[test]
    fn a_cancel_keeps_the_previous_file() {
        let folder = Folder::new("cancel");
        let path = folder.0.join("out.json");
        fs::write(&path, "previous").unwrap();
        let mut db = database();
        let calls = std::cell::Cell::new(0);
        let watch = Watch {
            progress: &|_| {},
            stopped: &|| {
                calls.set(calls.get() + 1);
                calls.get() > 4
            },
        };
        let stopped = db.export(&table("t", TARGET, None), Format::Json, &path, &watch);
        assert_eq!(stopped.err().as_deref(), Some(STOPPED));
        assert_eq!(fs::read_to_string(&path).unwrap(), "previous");
        assert_eq!(folder.entries(), ["out.json"]);
        // A finished export that is dropped instead of committed changes nothing.
        let staged =
            quiet(|watch| db.export(&table("t", TARGET, None), Format::Json, &path, watch));
        assert_eq!(folder.entries().len(), 2);
        drop(staged);
        assert_eq!(fs::read_to_string(&path).unwrap(), "previous");
        assert_eq!(folder.entries(), ["out.json"]);
    }

    #[test]
    fn bytea_text_is_read_in_both_output_forms() {
        assert_eq!(pg_bytes(r"\x00fF"), Some(vec![0, 255]));
        assert_eq!(pg_bytes(r"\x"), Some(vec![]));
        assert_eq!(pg_bytes(r"a\\\000\377"), Some(b"a\\\0\xff".to_vec()));
        for bad in [r"\x0", r"\xzz", r"\9", r"\400"] {
            assert_eq!(pg_bytes(bad), None, "{bad}");
        }
    }
}
