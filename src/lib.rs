use fallible_iterator::FallibleIterator;
pub mod bridge;
mod browse;
mod crash;
mod details;
pub mod diagnose;
pub mod export;
mod export_format;
pub mod import;
mod liveness;
pub mod logins;
mod mysql_reach;
mod paging;
mod pg_stream;
mod private_dir;
mod rds;
mod read_only;
mod remote_cancel;
mod row;
mod schema;
mod server;
mod session;
pub mod ssh;
mod table_script;
pub use export_format::Format as ExportFormat;
pub use session::Transaction;
#[derive(Serialize)]
struct Page {
    #[serde(flatten)]
    grid: Grid,
    fields: Vec<Vec<Option<String>>>,
    target: String,
}
use rusqlite::{Connection, types::ValueRef};
use serde::Serialize;
use serde_json::{Map, Value};
use server::Server;

pub const LIMIT: usize = 1000;
#[derive(Default, Serialize)]
pub struct Grid {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Option<String>>>,
    pub affected: u64,
    pub truncated: bool,
}
// Results move into JSON instead of going through `serde_json::to_value`, which
// would copy every cell and briefly hold two full copies of a large result.
// The produced value is identical to the derived serialization.
fn json_cells(cells: Vec<Option<String>>) -> Value {
    Value::Array(
        cells
            .into_iter()
            .map(|cell| cell.map_or(Value::Null, Value::String))
            .collect(),
    )
}
fn json_rows(rows: Vec<Vec<Option<String>>>) -> Value {
    Value::Array(rows.into_iter().map(json_cells).collect())
}
impl Grid {
    fn into_map(self) -> Map<String, Value> {
        let columns = Value::Array(self.columns.into_iter().map(Value::String).collect());
        [
            ("columns", columns),
            ("rows", json_rows(self.rows)),
            ("affected", Value::from(self.affected)),
            ("truncated", Value::Bool(self.truncated)),
        ]
        .into_iter()
        .map(|(key, value)| (key.to_owned(), value))
        .collect()
    }
    fn into_json(self) -> Value {
        Value::Object(self.into_map())
    }
}
impl Page {
    fn into_json(self) -> Value {
        let extra = [
            ("fields".to_owned(), json_rows(self.fields)),
            ("target".to_owned(), Value::String(self.target)),
        ];
        Value::Object(self.grid.into_map().into_iter().chain(extra).collect())
    }
}
pub enum Database {
    Local(read_only::LocalFile),
    Remote(Box<Server>, bool),
}
type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
fn quote(s: &str, c: char) -> String {
    format!("{c}{}{c}", s.replace(c, &format!("{c}{c}")))
}
fn ident(s: &str) -> String {
    quote(s, '"')
}
impl Database {
    pub fn connect(url: &str) -> Result<Self> {
        Self::open(url, false, None, None, false)
    }
    fn open(
        url: &str,
        existing: bool,
        ca: Option<&str>,
        ssh: Option<ssh::Request>,
        read_only: bool,
    ) -> Result<Self> {
        let ca = ca.filter(|s| !s.trim().is_empty());
        if url.starts_with("postgres://")
            || url.starts_with("postgresql://")
            || url.starts_with("mysql://")
        {
            let ssh = ssh.map(ssh::Request::validate).transpose()?;
            let mut db = Self::Remote(
                Box::new(Server::connect(url, ca, ssh)?),
                url.starts_with("mysql://"),
            );
            if read_only {
                db.begin_read_only()?;
            }
            return Ok(db);
        }
        if ssh.is_some() {
            return Err("SQLite files do not use SSH. Turn off the SSH tunnel.".into());
        }
        if url.trim().is_empty() {
            return Err("Enter a file path.".into());
        }
        if url != ":memory:" && !std::path::Path::new(url).is_absolute() {
            return Err("Choose an SQLite file or enter its absolute path.".into());
        }
        if ca.is_some() {
            return Err("SQLite files do not use TLS. Clear the CA bundle.".into());
        }
        let conn = if read_only {
            Self::open_read_only_file(url)?
        } else if existing && url != ":memory:" {
            Connection::open_with_flags(url, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE).map_err(
                |e| format!("Cannot reopen this SQLite file. Check its path and permissions. {e}"),
            )?
        } else {
            Connection::open(url).map_err(err)?
        };
        conn.busy_timeout(std::time::Duration::from_secs(5))
            .map_err(err)?;
        conn.execute_batch("PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;")
            .map_err(err)?;
        conn.query_row("SELECT count(*) FROM sqlite_master", [], |_| Ok(()))
            .map_err(err)?;
        Ok(Self::Local(read_only::LocalFile::new(conn, read_only)))
    }
    pub fn query(&mut self, sql: &str) -> Result<Grid> {
        let conn = match self {
            Self::Remote(s, _) => return s.query(sql),
            Self::Local(c) => c,
        };
        Self::sqlite_batch(conn, sql, || false)
    }
    fn sqlite_batch(conn: &Connection, sql: &str, interrupted: impl Fn() -> bool) -> Result<Grid> {
        let mut batch = rusqlite::Batch::new(conn, sql);
        let mut grid = Grid::default();
        while let Some(stmt) = batch.next().map_err(err)? {
            if interrupted() {
                return Err("interrupted".into());
            }
            grid = Self::read(stmt)?;
        }
        Ok(grid)
    }
    fn read(mut stmt: rusqlite::Statement) -> Result<Grid> {
        if stmt.column_count() == 0 {
            return Ok(Grid {
                affected: stmt.execute([]).map_err(err)? as u64,
                ..Default::default()
            });
        }
        let mut grid = Grid {
            columns: stmt.column_names().into_iter().map(String::from).collect(),
            ..Default::default()
        };
        let mut rows = stmt.query([]).map_err(err)?;
        while let Some(r) = rows.next().map_err(err)? {
            if grid.rows.len() == LIMIT {
                grid.truncated = true;
                break;
            }
            let row = (0..grid.columns.len())
                .map(|i| {
                    Ok(match r.get_ref(i).map_err(err)? {
                        ValueRef::Null => None,
                        ValueRef::Integer(x) => Some(x.to_string()),
                        ValueRef::Real(x) => Some(x.to_string()),
                        ValueRef::Text(x) => Some(String::from_utf8_lossy(x).into_owned()),
                        ValueRef::Blob(x) => Some(format!("[binary · {} bytes]", x.len())),
                    })
                })
                .collect::<Result<_>>()?;
            grid.rows.push(row)
        }
        Ok(grid)
    }
    fn scope(&mut self) -> Result<String> {
        let sql = match self {
            Self::Local(_) => return Ok("main".into()),
            Self::Remote(_, true) => "SELECT database()",
            Self::Remote(_, false) => {
                "SELECT current_database() || ' · search_path = ' || current_setting('search_path')"
            }
        };
        self.query(sql)?
            .rows
            .first()
            .and_then(|r| r[0].clone())
            .ok_or_else(|| "No active database".into())
    }
    fn catalog(&mut self) -> Result<Grid> {
        self.query(match self{
 Self::Local(_)=>"SELECT name,type FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name",
 Self::Remote(_,true)=>"SELECT table_name,if(table_type='VIEW','view','table') FROM information_schema.tables WHERE BINARY table_schema=BINARY database() ORDER BY 1",
 Self::Remote(_,false)=>"SELECT table_name,case when table_type='VIEW' then 'view' else 'table' end FROM information_schema.tables WHERE table_schema=current_schema() ORDER BY 1"
 })
    }
    fn columns(&mut self, table: &str) -> Result<Grid> {
        let sql = self.columns_sql(table, false);
        self.query(&sql)
    }
    /// Column metadata as `[name, type, is_key]`. With `scoped`, remote
    /// engines add a fourth column naming the schema the rows were read from,
    /// so a page learns its target and fields in one consistent round trip.
    fn columns_sql(&self, table: &str, scoped: bool) -> String {
        let t = quote(table, '\'');
        match self {
            Self::Local(_) => format!(
                "SELECT name,type,CASE WHEN pk>0 THEN '1' ELSE '0' END FROM pragma_table_xinfo({t},'main') WHERE hidden<>1 ORDER BY cid"
            ),
            Self::Remote(_, true) => {
                let scope = if scoped { ",table_schema" } else { "" };
                format!(
                    "SELECT column_name,column_type,if(column_key='PRI','1','0'){scope} FROM information_schema.columns WHERE BINARY table_schema=BINARY database() AND BINARY table_name=X'{}' ORDER BY ordinal_position",
                    paging::hex(table)
                )
            }
            Self::Remote(_, false) => {
                let scope = if scoped { ",n.nspname" } else { "" };
                format!(
                    "SELECT a.attname,format_type(a.atttypid,a.atttypmod),case when exists(select 1 from pg_constraint k where k.conrelid=c.oid and k.contype='p' and a.attnum=any(k.conkey)) then '1' else '0' end{scope} FROM pg_attribute a join pg_class c on a.attrelid=c.oid join pg_namespace n on c.relnamespace=n.oid where n.nspname=current_schema() and c.relname=E{} and a.attnum>0 and not a.attisdropped order by a.attnum",
                    t.replace('\\', "\\\\")
                )
            }
        }
    }
    fn page(
        &mut self,
        table: &str,
        offset: u32,
        after: Option<&paging::Cursor>,
        browse: Option<&browse::Browse>,
    ) -> Result<Page> {
        let dialect = self.dialect();
        let (name, fields) = self.page_source(table)?;
        let keys = fields
            .rows
            .iter()
            .filter(|r| r[2].as_deref() == Some("1"))
            .filter_map(|r| r[0].as_deref())
            .collect::<Vec<_>>();
        // A temporary MySQL table can shadow even a schema-qualified name.
        // Check before pairing base-table keys with potentially unrelated rows.
        if !keys.is_empty() {
            self.verify_mysql_base(&name)?;
        }
        let custom = match browse {
            Some(browse) => browse.plan(&name, dialect, &fields, &keys)?,
            None => None,
        };
        let sql = match custom {
            // Filtered or sorted pages always use OFFSET: a key cursor
            // does not follow a custom order or filter.
            Some(plan) => {
                let filter = plan
                    .filter
                    .map(|f| format!(" WHERE {f}"))
                    .unwrap_or_default();
                format!(
                    "SELECT * FROM {name}{filter} {} LIMIT 101 OFFSET {offset}",
                    plan.order
                )
            }
            None => self.plain_page_sql(&name, table, &fields, &keys, offset, after)?,
        };
        let mut grid = self.query(&sql)?;
        grid.truncated = grid.rows.len() > 100;
        grid.rows.truncate(100);
        Ok(Page {
            grid,
            fields: fields.rows,
            target: name,
        })
    }
    /// Key order with a verified integer-key cursor reads the next page by
    /// index seek; every other case keeps OFFSET paging.
    fn plain_page_sql(
        &mut self,
        name: &str,
        table: &str,
        fields: &Grid,
        keys: &[&str],
        offset: u32,
        after: Option<&paging::Cursor>,
    ) -> Result<String> {
        let order = browse::order_by(self.dialect(), None, keys);
        let seek = match after {
            Some(cursor) if !fields.truncated => self.seek_filter(cursor, name, table, keys)?,
            _ => None,
        };
        Ok(match seek {
            Some(filter) => format!("SELECT * FROM {name} WHERE {filter} {order} LIMIT 101"),
            None => format!("SELECT * FROM {name} {order} LIMIT 101 OFFSET {offset}"),
        })
    }
    pub fn edit(
        &mut self,
        table: &str,
        keys: Vec<(String, String)>,
        column: &str,
        old: Option<String>,
        value: Option<String>,
    ) -> Result<()> {
        self.edit_target(table, keys, column, old, value, None)
    }
    fn edit_target(
        &mut self,
        table: &str,
        keys: Vec<(String, String)>,
        column: &str,
        old: Option<String>,
        value: Option<String>,
        target: Option<&str>,
    ) -> Result<()> {
        let qualified = self.qualified_table(table)?;
        if target.is_some_and(|t| t != qualified) {
            return Err("The active schema changed. Refresh the table before editing.".into());
        }
        self.verify_mysql_base(&qualified)?;
        let fields = self.columns(table)?;
        if fields.truncated {
            return Err("Cannot verify every key column.".into());
        }
        let pk = fields
            .rows
            .iter()
            .filter(|r| r[2].as_deref() == Some("1"))
            .filter_map(|r| r[0].as_deref())
            .collect::<Vec<_>>();
        if pk.is_empty()
            || keys.len() != pk.len()
            || !pk.iter().all(|k| keys.iter().any(|(n, _)| n == k))
            || pk.contains(&column)
            || !fields.rows.iter().any(|r| r[0].as_deref() == Some(column))
        {
            return Err("This cell requires a complete primary key and an editable column.".into());
        }
        // Untyped and binary SQLite keys do not round-trip through a text grid.
        if matches!(self, Self::Local(_))
            && fields.rows.iter().any(|field| {
                let ty = field[1]
                    .as_deref()
                    .unwrap_or_default()
                    .trim()
                    .to_uppercase();
                field[2].as_deref() == Some("1")
                    && (ty.is_empty() || ty.contains("BLOB") || ty == "ANY")
            })
        {
            return Err("This primary key can contain mixed storage types. Use explicit SQL to edit this table.".into());
        }
        if keys.iter().any(|(_, value)| {
            value.starts_with("[binary · ")
                || value.ends_with(" binary bytes>")
                || value.contains('�')
        }) {
            return Err("A key value cannot be represented as text.".into());
        }
        let conn = match self {
            Self::Remote(s, _) => return s.edit(&qualified, keys, column, old, value),
            Self::Local(c) => c,
        };
        let filter = keys
            .iter()
            .map(|(name, _)| format!("{} = ?", ident(name)))
            .collect::<Vec<_>>()
            .join(" AND ");
        let sql = format!(
            "UPDATE {} SET {}=? WHERE {filter} AND {} COLLATE BINARY IS ?",
            qualified,
            ident(column),
            ident(column)
        );
        let args = std::iter::once(value)
            .chain(keys.into_iter().map(|(_, v)| Some(v)))
            .chain([old]);
        let tx = conn.savepoint().map_err(err)?;
        if tx
            .execute(&sql, rusqlite::params_from_iter(args))
            .map_err(err)?
            != 1
        {
            return Err("Row changed or disappeared. Refresh and try again.".into());
        }
        tx.commit().map_err(err)
    }
}

#[cfg(test)]
mod json_tests {
    use super::*;

    fn grid() -> Grid {
        Grid {
            columns: vec!["id".into(), "name \"q\"".into(), "".into()],
            rows: vec![
                vec![Some("1".into()), None, Some("é · 東京".into())],
                vec![Some("".into()), Some("[binary · 3 bytes]".into()), None],
            ],
            affected: u64::MAX,
            truncated: true,
        }
    }

    #[test]
    fn grid_json_matches_derived_serialization() {
        assert_eq!(grid().into_json(), serde_json::to_value(grid()).unwrap());
        let empty = Grid::default();
        assert_eq!(
            Grid::default().into_json(),
            serde_json::to_value(empty).unwrap()
        );
    }

    #[test]
    fn page_json_matches_derived_serialization() {
        let page = || Page {
            grid: grid(),
            fields: vec![vec![
                Some("id".into()),
                Some("INTEGER".into()),
                Some("1".into()),
            ]],
            target: "\"main\".\"t\"".into(),
        };
        let moved = page().into_json();
        assert_eq!(moved, serde_json::to_value(page()).unwrap());
        assert_eq!(moved["target"], "\"main\".\"t\"");
        assert_eq!(moved["rows"][0][1], Value::Null);
    }
}
