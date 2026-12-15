//! Full-table CSV export.
//!
//! One `SELECT * FROM <validated target>` per export, with the same filter
//! and sort rules as table browsing (`browse::Browse::plan`), streamed row by
//! row into a temporary file beside the destination. The file is synced and
//! renamed over the destination only after every row is written, so a failed
//! or interrupted export never leaves a partial file behind.
//!
//! Output matches the in-app grid export: every non-NULL value is quoted,
//! NULL is an empty unquoted field, records end with CRLF. It also starts
//! with a UTF-8 byte order mark so spreadsheet apps detect the encoding, and
//! text a spreadsheet would run as a formula is prefixed with `'`.
use crate::server::Server;
use crate::{Database, Result, browse, err};
use rusqlite::{Connection, types::ValueRef};
use std::borrow::Cow;
use std::fs::{self, File, OpenOptions};
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use tokio_postgres::SimpleQueryMessage;

const EXTENSION: &str = "csv";
const BOM: &[u8] = b"\xEF\xBB\xBF";
const BUFFER_BYTES: usize = 64 * 1024;
/// Leading characters that make spreadsheet apps evaluate a cell.
const FORMULA_STARTS: [char; 6] = ['=', '+', '-', '@', '\t', '\r'];
const STALE: &str = "The active schema changed. Refresh the table before exporting.";
const MISSING: &str = "This table no longer exists. Refresh the table list.";
const BAD_PATH: &str = "Choose a file name in an existing folder.";

static SEQUENCE: AtomicU64 = AtomicU64::new(0);

/// The destination with a `.csv` extension. A different or missing extension
/// gets `.csv` appended rather than replaced, so `report.exe` becomes
/// `report.exe.csv` and is never written as an executable name.
pub(crate) fn csv_path(path: &Path) -> Result<PathBuf> {
    let name = path.file_name().filter(|n| !n.is_empty()).ok_or(BAD_PATH)?;
    if !path.is_absolute() {
        return Err(BAD_PATH.into());
    }
    let has_csv = path
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case(EXTENSION));
    if has_csv {
        return Ok(path.to_path_buf());
    }
    let mut renamed = name.to_os_string();
    renamed.push(".");
    renamed.push(EXTENSION);
    Ok(path.with_file_name(renamed))
}

fn write_error(e: io::Error) -> String {
    format!("Cannot write the CSV file. {e}")
}

/// A plain number such as `-12.5` or `+3e4` is data, not a formula.
fn is_number(text: &str) -> bool {
    text.bytes()
        .all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'e' | b'E' | b'+' | b'-'))
        && text.parse::<f64>().is_ok()
}

fn needs_guard(text: &str) -> bool {
    text.starts_with(FORMULA_STARTS) && !is_number(text)
}

fn write_cell(out: &mut impl Write, cell: Option<&str>) -> io::Result<()> {
    let Some(text) = cell else {
        return Ok(());
    };
    out.write_all(b"\"")?;
    if needs_guard(text) {
        out.write_all(b"'")?;
    }
    for (i, part) in text.split('"').enumerate() {
        if i > 0 {
            out.write_all(b"\"\"")?;
        }
        out.write_all(part.as_bytes())?;
    }
    out.write_all(b"\"")
}

fn write_record<'a>(
    out: &mut impl Write,
    cells: impl IntoIterator<Item = Option<&'a str>>,
) -> io::Result<()> {
    for (i, cell) in cells.into_iter().enumerate() {
        if i > 0 {
            out.write_all(b",")?;
        }
        write_cell(out, cell)?;
    }
    out.write_all(b"\r\n")
}

/// Same text as the grid shows for each SQLite value.
fn sqlite_text(value: ValueRef<'_>) -> Option<Cow<'_, str>> {
    match value {
        ValueRef::Null => None,
        ValueRef::Integer(x) => Some(Cow::Owned(x.to_string())),
        ValueRef::Real(x) => Some(Cow::Owned(x.to_string())),
        ValueRef::Text(x) => Some(String::from_utf8_lossy(x)),
        ValueRef::Blob(x) => Some(Cow::Owned(format!("[binary · {} bytes]", x.len()))),
    }
}

fn stream_sqlite(conn: &Connection, sql: &str, out: &mut impl Write) -> Result<u64> {
    let mut stmt = conn.prepare(sql).map_err(err)?;
    let names = stmt
        .column_names()
        .into_iter()
        .map(String::from)
        .collect::<Vec<_>>();
    write_record(out, names.iter().map(|n| Some(n.as_str()))).map_err(write_error)?;
    let mut rows = stmt.query([]).map_err(err)?;
    let mut count = 0u64;
    while let Some(row) = rows.next().map_err(err)? {
        let cells = (0..names.len())
            .map(|i| row.get_ref(i).map(sqlite_text))
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(err)?;
        write_record(out, cells.iter().map(|c| c.as_deref())).map_err(write_error)?;
        count += 1;
    }
    Ok(count)
}

/// The session must drain the whole result to stay usable, so after a write
/// error the remaining rows are read and discarded, and the error returned.
fn stream_postgres(
    session: &mut crate::pg_stream::PgSession,
    sql: &str,
    out: &mut impl Write,
) -> Result<u64> {
    let mut count = 0u64;
    let mut failure: Option<io::Error> = None;
    session.simple_query(sql, |message| {
        if failure.is_some() {
            return;
        }
        let written = match message {
            SimpleQueryMessage::RowDescription(columns) => {
                write_record(out, columns.iter().map(|c| Some(c.name())))
            }
            SimpleQueryMessage::Row(row) => {
                count += 1;
                write_record(out, (0..row.len()).map(|i| row.get(i)))
            }
            _ => Ok(()),
        };
        failure = written.err();
    })?;
    match failure {
        Some(e) => Err(write_error(e)),
        None => Ok(count),
    }
}

fn stream_mysql(conn: &mut mysql::Conn, sql: &str, out: &mut impl Write) -> Result<u64> {
    use mysql::prelude::Queryable;
    let mut result = conn.query_iter(sql).map_err(err)?;
    let Some(set) = result.iter() else {
        return Ok(0);
    };
    let names = set
        .columns()
        .as_ref()
        .iter()
        .map(|c| c.name_str().into_owned())
        .collect::<Vec<_>>();
    write_record(out, names.iter().map(|n| Some(n.as_str()))).map_err(write_error)?;
    let mut count = 0u64;
    for row in set {
        let cells = row
            .map_err(err)?
            .unwrap()
            .into_iter()
            .map(crate::server::mysql_cell)
            .collect::<Vec<_>>();
        write_record(out, cells.iter().map(Option::as_deref)).map_err(write_error)?;
        count += 1;
    }
    Ok(count)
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
        Ok((Self { path }, file))
    }

    fn persist(self, destination: &Path) -> Result<()> {
        fs::rename(&self.path, destination).map_err(write_error)
    }
}

impl Drop for Temporary {
    fn drop(&mut self) {
        match fs::remove_file(&self.path) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => {
                eprintln!("Cannot remove {}: {e}", self.path.display())
            }
            _ => {}
        }
    }
}

impl Database {
    /// Builds the single export `SELECT` for `table`, checked against the
    /// `target` the page was read from and the page's filter and sort.
    fn export_sql(
        &mut self,
        table: &str,
        target: &str,
        browse: Option<&browse::Browse>,
    ) -> Result<String> {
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
        Ok(format!("SELECT * FROM {name}{filter} {order}")
            .trim_end()
            .to_owned())
    }

    fn stream_csv(&mut self, sql: &str, out: &mut impl Write) -> Result<u64> {
        match self {
            Self::Local(conn) => stream_sqlite(conn, sql, out),
            Self::Remote(server, _) => match server.as_mut() {
                Server::Postgres(session) => stream_postgres(session, sql, out),
                Server::Mysql(conn) => stream_mysql(&mut conn.conn, sql, out),
            },
        }
    }

    /// Writes every row of `table` that matches the page's filter, in its
    /// sort order, to `path` (with `.csv` ensured, see `csv_path`). Returns
    /// the number of data rows written. The destination changes only when
    /// the whole export succeeds.
    pub(crate) fn export_csv(
        &mut self,
        table: &str,
        target: &str,
        browse: Option<&browse::Browse>,
        path: &Path,
    ) -> Result<u64> {
        let destination = csv_path(path)?;
        if destination.is_dir() {
            return Err(BAD_PATH.into());
        }
        let sql = self.export_sql(table, target, browse)?;
        let (temporary, file) = Temporary::create(&destination)?;
        let mut out = BufWriter::with_capacity(BUFFER_BYTES, file);
        out.write_all(BOM).map_err(write_error)?;
        let count = self.stream_csv(&sql, &mut out)?;
        let file = out.into_inner().map_err(|e| write_error(e.into_error()))?;
        file.sync_all().map_err(write_error)?;
        drop(file);
        temporary.persist(&destination)?;
        Ok(count)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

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

    #[test]
    fn cells_are_quoted_and_formulas_neutralized() {
        let mut out = Vec::new();
        write_record(
            &mut out,
            [
                None,
                Some(""),
                Some("a\"b"),
                Some("=HYPERLINK(1)"),
                Some("+1"),
                Some("-x"),
                Some("@x"),
                Some("\tx"),
                Some("\rx"),
                Some("-12.5e3"),
                Some("-"),
            ],
        )
        .unwrap();
        assert_eq!(
            String::from_utf8(out).unwrap(),
            ",\"\",\"a\"\"b\",\"'=HYPERLINK(1)\",\"+1\",\"'-x\",\"'@x\",\"'\tx\",\"'\rx\",\"-12.5e3\",\"'-\"\r\n"
        );
    }

    #[test]
    fn csv_extension_is_ensured_without_replacing_names() {
        let base = std::env::temp_dir();
        let check = |name: &str, expected: &str| {
            assert_eq!(csv_path(&base.join(name)).unwrap(), base.join(expected));
        };
        check("out.csv", "out.csv");
        check("out.CSV", "out.CSV");
        check("out", "out.csv");
        check("run.exe", "run.exe.csv");
        check("rows.v2", "rows.v2.csv");
        assert!(csv_path(Path::new("relative.csv")).is_err());
        assert!(csv_path(Path::new("/")).is_err());
    }

    #[test]
    fn exports_every_row_in_key_order() {
        let folder = Folder::new("all");
        let path = folder.0.join("out.csv");
        let mut db = database();
        assert_eq!(db.export_csv("t", TARGET, None, &path).unwrap(), 9);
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
        assert_eq!(db.export_csv("t", TARGET, None, &path).unwrap(), 2500);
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
        assert_eq!(db.export_csv("t", TARGET, Some(&view), &path).unwrap(), 8);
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
            db.export_csv("t", TARGET, Some(&contains), &path).unwrap(),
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
        let stale = db.export_csv("t", "\"main\".\"other\"", None, &path);
        assert_eq!(stale.err().as_deref(), Some(STALE));
        let mismatched = browse(json!({"target": "\"main\".\"u\""}));
        assert!(
            db.export_csv("t", TARGET, Some(&mismatched), &path)
                .is_err()
        );
        let unknown = browse(json!({
            "target": TARGET,
            "sort": {"column": "id) ; DROP TABLE t; --", "desc": false}
        }));
        assert!(db.export_csv("t", TARGET, Some(&unknown), &path).is_err());
        let missing = db.export_csv("gone", "\"main\".\"gone\"", None, &path);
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
        let failed = db.export_csv("v", "\"main\".\"v\"", None, &path);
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
        assert_eq!(db.export_csv("t", TARGET, None, &path).unwrap(), 1);
        assert_eq!(read(&path), "\"id\"\r\n\"1\"\r\n");
        let directory = folder.0.join("dir.csv");
        fs::create_dir(&directory).unwrap();
        assert_eq!(
            db.export_csv("t", TARGET, None, &directory)
                .err()
                .as_deref(),
            Some(BAD_PATH)
        );
        let nowhere = folder.0.join("missing").join("out.csv");
        assert_eq!(
            db.export_csv("t", TARGET, None, &nowhere).err().as_deref(),
            Some(BAD_PATH)
        );
        assert_eq!(folder.entries(), ["dir.csv", "out.csv"]);
    }
}
