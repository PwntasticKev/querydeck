//! Single-queue table export. Read typed literals directly, never from the
//! paginated display grid. Bound the script to the native SQL file limit.
use crate::browse::Dialect;
use crate::export::sqlite_cell;
use crate::export_format::write_literal;
use crate::{Database, Result, err, ident, quote, server::Server};
use rusqlite::types::ValueRef;
use tokio_postgres::SimpleQueryMessage;
const MAX: usize = 4 * 1024 * 1024;
const LARGE: &str = "SQL scripts are limited to 4 MiB. Use Export data for a full export.";

fn append(out: &mut String, text: &str) -> Result<()> {
    if text.len() > MAX.saturating_sub(out.len()) {
        return Err(LARGE.into());
    }
    out.push_str(text);
    Ok(())
}

fn sqlite_literal(value: ValueRef<'_>) -> Result<String> {
    if let ValueRef::Text(bytes) | ValueRef::Blob(bytes) = value
        && bytes.len() > MAX / 2
    {
        return Err(LARGE.into());
    }
    let mut literal = Vec::new();
    write_literal(&mut literal, Dialect::Sqlite, &sqlite_cell(value)).map_err(err)?;
    String::from_utf8(literal).map_err(err)
}

fn sqlite_script(conn: &rusqlite::Connection, table: &str, target: &str) -> Result<String> {
    let ddl: String = conn
        .query_row(
            "SELECT sql FROM main.sqlite_schema WHERE type='table' AND name=?1",
            [table],
            |r| r.get(0),
        )
        .map_err(err)?;
    if ddl.to_ascii_uppercase().starts_with("CREATE VIRTUAL") {
        return Err("Use the virtual table provider’s export tool.".into());
    }
    let mut out = String::new();
    append(&mut out, &ddl)?;
    append(&mut out, ";\n")?;
    let names = sqlite_writable(conn, table)?
        .iter()
        .map(|name| ident(name))
        .collect::<Vec<_>>();
    let columns = names.join(", ");
    let prefix = format!("INSERT INTO {target} ({columns}) VALUES (");
    let mut stmt = conn
        .prepare(&format!("SELECT {columns} FROM {target}"))
        .map_err(err)?;
    let mut rows = stmt.query([]).map_err(err)?;
    while let Some(row) = rows.next().map_err(err)? {
        append(&mut out, &prefix)?;
        for index in 0..names.len() {
            if index > 0 {
                append(&mut out, ", ")?;
            }
            append(&mut out, &sqlite_literal(row.get_ref(index).map_err(err)?)?)?;
        }
        append(&mut out, ");\n")?;
    }
    // Replaying inserts must not fire the original table's triggers.
    let mut extras = conn.prepare("SELECT sql FROM main.sqlite_schema WHERE tbl_name=?1 AND type IN ('index','trigger') AND sql IS NOT NULL ORDER BY type,name").map_err(err)?;
    for sql in extras
        .query_map([table], |r| r.get::<_, String>(0))
        .map_err(err)?
    {
        append(&mut out, &sql.map_err(err)?)?;
        append(&mut out, ";\n")?;
    }
    Ok(out)
}

/// The columns an INSERT may name, in table order.
pub(crate) struct Writable {
    pub(crate) names: Vec<String>,
    /// PostgreSQL GENERATED ALWAYS AS IDENTITY refuses explicit values
    /// without OVERRIDING SYSTEM VALUE.
    pub(crate) identity: bool,
}

fn sqlite_writable(conn: &rusqlite::Connection, table: &str) -> Result<Vec<String>> {
    conn.prepare("SELECT name FROM pragma_table_xinfo(?1,'main') WHERE hidden=0 ORDER BY cid")
        .map_err(err)?
        .query_map([table], |r| r.get(0))
        .map_err(err)?
        .collect::<rusqlite::Result<_>>()
        .map_err(err)
}

impl Database {
    pub(crate) fn writable_columns(&mut self, table: &str) -> Result<Writable> {
        if let Self::Local(conn) = self {
            return Ok(Writable {
                names: sqlite_writable(conn, table)?,
                identity: false,
            });
        }
        let postgres = matches!(self, Self::Remote(_, false));
        let fields = self.writable_fields(table)?;
        Ok(Writable {
            identity: postgres && fields.iter().any(|row| row[1].as_deref() == Some("a")),
            names: fields
                .into_iter()
                .filter_map(|row| row.into_iter().next().flatten())
                .collect(),
        })
    }

    /// Server columns that are not generated, as `[name, data type]` on MySQL
    /// and `[name, identity kind]` on PostgreSQL.
    fn writable_fields(&mut self, table: &str) -> Result<Vec<Vec<Option<String>>>> {
        let metadata = if matches!(self, Self::Remote(_, true)) {
            format!(
                "SELECT column_name,data_type FROM information_schema.columns WHERE BINARY table_schema=BINARY database() AND BINARY table_name=X'{}' AND extra NOT LIKE '%VIRTUAL GENERATED%' AND extra NOT LIKE '%STORED GENERATED%' ORDER BY ordinal_position",
                crate::paging::hex(table)
            )
        } else {
            format!(
                "SELECT attname,attidentity::text FROM pg_attribute WHERE attrelid={} AND attnum>0 AND NOT attisdropped AND attgenerated='' ORDER BY attnum",
                crate::details::pg_relation(table)
            )
        };
        let fields = self.query(&metadata)?;
        if fields.rows.is_empty() || fields.truncated {
            return Err("Cannot determine all writable columns.".into());
        }
        Ok(fields.rows)
    }

    pub(crate) fn table_script(&mut self, table: &str) -> Result<String> {
        let target = self.qualified_table(table)?;
        if let Self::Local(conn) = self {
            return sqlite_script(conn, table, &target);
        }
        self.verify_mysql_base(&target)?;
        let mysql = matches!(self, Self::Remote(_, true));
        let mut out = String::new();
        if !mysql {
            append(
                &mut out,
                "-- Reconstructed PostgreSQL DDL. Review dependencies, sequences and privileges.\n",
            )?;
        }
        append(&mut out, &self.ddl(table)?)?;
        append(&mut out, "\n")?;
        let fields = self.writable_fields(table)?;
        let delimiter = if mysql { '`' } else { '"' };
        let columns = fields
            .iter()
            .map(|row| {
                row[0]
                    .as_deref()
                    .map(|s| quote(s, delimiter))
                    .ok_or("Missing column name.")
            })
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let override_id = if !mysql && fields.iter().any(|row| row[1].as_deref() == Some("a")) {
            " OVERRIDING SYSTEM VALUE"
        } else {
            ""
        };
        // SHOW CREATE TABLE uses an unqualified destination. Keep its inserts
        // in the same database chosen by the person restoring the script.
        let destination = if mysql {
            quote(table, '`')
        } else {
            target.clone()
        };
        let prefix = format!(
            "INSERT INTO {destination} ({}){override_id} VALUES (",
            columns.join(", ")
        );
        let expressions = columns
            .iter()
            .zip(&fields)
            .map(|(column, row)| {
                if !mysql {
                    return format!("pg_catalog.quote_nullable({column}::text)");
                }
                // Hex avoids backslash escapes regardless of sql_mode. Cast numbers
                // to text before HEX so their bytes represent decimal digits.
                match row[1].as_deref() {
                    Some(
                        "binary" | "varbinary" | "tinyblob" | "blob" | "mediumblob" | "longblob"
                        | "bit",
                    ) => format!("IFNULL(CONCAT('X''',HEX({column}),''''),'NULL')"),
                    _ => format!("IFNULL(CONCAT('CONVERT(X''',HEX(CAST({column} AS CHAR CHARACTER SET utf8mb4)),''' USING utf8mb4)'),'NULL')"),
                }
            })
            .collect::<Vec<_>>();
        let sql = format!("SELECT {} FROM {target}", expressions.join(", "));
        match self {
            Self::Remote(server, _) => stream_remote(server, &sql, &prefix, &mut out)?,
            Self::Local(_) => unreachable!(),
        }
        Ok(out)
    }
}

fn stream_remote(server: &mut Server, sql: &str, prefix: &str, out: &mut String) -> Result<()> {
    use mysql::prelude::Queryable;
    match server {
        Server::Postgres(session) => {
            let mut result = Ok(());
            session.simple_query(sql, |message| {
                if result.is_err() {
                    return;
                }
                if let SimpleQueryMessage::Row(row) = message {
                    result = append_row(out, prefix, (0..row.len()).map(|i| row.get(i)));
                }
            })?;
            result
        }
        Server::Mysql(session) => {
            let mut result = session.conn.query_iter(sql).map_err(err)?;
            let set = result.iter().ok_or("Missing SQL export result.")?;
            for row in set {
                let row = row.map_err(err)?;
                append_row(
                    out,
                    prefix,
                    (0..row.len()).map(|i| match row.as_ref(i) {
                        Some(mysql::Value::Bytes(bytes)) => std::str::from_utf8(bytes).ok(),
                        _ => None,
                    }),
                )?;
            }
            Ok(())
        }
    }
}

fn append_row<'a>(
    out: &mut String,
    prefix: &str,
    values: impl Iterator<Item = Option<&'a str>>,
) -> Result<()> {
    append(out, prefix)?;
    for (index, value) in values.enumerate() {
        if index > 0 {
            append(out, ", ")?;
        }
        append(out, value.ok_or("Missing SQL literal.")?)?;
    }
    append(out, ");\n")
}
