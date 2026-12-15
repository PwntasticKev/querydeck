//! Keyset ("seek") paging for the next table page.
//!
//! A cursor is only honoured when the table is a verified real base table
//! whose primary key is a single genuine integer column. Anything else returns
//! `None`, and the caller falls back to OFFSET paging. Cursor text is never
//! interpolated: the value is parsed to an `i64` and re-rendered by Rust.
use crate::{Database, Grid, quote};
use serde_json::Value;

/// Longest accepted cursor text: 19 digits plus an optional sign.
const MAX_CURSOR_LEN: usize = 20;
const CURSOR_KEYS: [&str; 3] = ["target", "column", "value"];
const PG_INTEGERS: [&str; 3] = ["smallint", "integer", "bigint"];
const MYSQL_INTEGERS: [&str; 5] = ["tinyint", "smallint", "mediumint", "int", "bigint"];

#[derive(Debug, PartialEq)]
pub(crate) struct Cursor {
    target: String,
    column: String,
    value: i64,
}

impl Cursor {
    /// Accepts exactly `{target, column, value}`, all strings. Any other
    /// shape yields `None` so paging falls back to OFFSET.
    pub(crate) fn from_json(raw: Option<&Value>) -> Option<Self> {
        let object = raw?.as_object()?;
        if object.len() != CURSOR_KEYS.len() || !CURSOR_KEYS.iter().all(|k| object.contains_key(*k))
        {
            return None;
        }
        let text = |key: &str| object.get(key)?.as_str().map(str::to_owned);
        Some(Self {
            target: text("target")?,
            column: text("column")?,
            value: canonical_integer(object.get("value")?.as_str()?)?,
        })
    }
}

/// Parses `-?(0|[1-9][0-9]*)` into an `i64`, excluding `-0` and `i64::MIN`
/// (whose literal is not a plain bigint in every engine).
pub(crate) fn canonical_integer(text: &str) -> Option<i64> {
    let digits = text.strip_prefix('-').unwrap_or(text);
    let canonical = !digits.is_empty()
        && text.len() <= MAX_CURSOR_LEN
        && digits.bytes().all(|b| b.is_ascii_digit())
        && (digits == "0" || !digits.starts_with('0'))
        && text != "-0";
    if !canonical {
        return None;
    }
    text.parse::<i64>().ok().filter(|n| *n != i64::MIN)
}

pub(crate) fn hex(text: &str) -> String {
    text.bytes().map(|b| format!("{b:02x}")).collect()
}

fn single_row(grid: &Grid) -> Option<&[Option<String>]> {
    match grid.rows.as_slice() {
        [row] if !grid.truncated => Some(row.as_slice()),
        _ => None,
    }
}

fn is_mysql_integer(column_type: &str) -> bool {
    let ty = column_type.trim().to_ascii_lowercase();
    let ty = ty.strip_suffix(" unsigned").unwrap_or(&ty);
    let base = match ty.split_once('(') {
        Some((base, width)) => width
            .strip_suffix(')')
            .filter(|w| !w.is_empty() && w.bytes().all(|b| b.is_ascii_digit()))
            .map(|_| base),
        None => Some(ty),
    };
    base.is_some_and(|b| MYSQL_INTEGERS.contains(&b))
}

impl Database {
    /// Returns a `WHERE` predicate for seek paging, or `None` to use OFFSET.
    pub(crate) fn seek_filter(
        &mut self,
        cursor: &Cursor,
        target: &str,
        table: &str,
        keys: &[&str],
    ) -> crate::Result<Option<String>> {
        if cursor.target != target || keys != [cursor.column.as_str()] {
            return Ok(None);
        }
        let delimiter = if matches!(self, Self::Remote(_, true)) {
            '`'
        } else {
            '"'
        };
        let filter = format!("{} > {}", quote(&cursor.column, delimiter), cursor.value);
        let (local, mysql) = (matches!(self, Self::Local(_)), delimiter == '`');
        let verified = if local {
            self.sqlite_rowid_key(table, &cursor.column)
        } else if mysql {
            self.mysql_integer_key(table, &cursor.column)
        } else {
            self.pg_integer_key(table, &cursor.column, target)
        };
        Ok(verified?.then_some(filter))
    }

    /// A real rowid alias has no separate primary-key index. This also
    /// rules out the INTEGER PRIMARY KEY DESC exception without relying
    /// on the human-readable EXPLAIN output.
    pub(crate) fn sqlite_rowid_key(&mut self, table: &str, column: &str) -> crate::Result<bool> {
        let literal = quote(table, '\'');
        let shape = format!(
            "SELECT x.name FROM pragma_table_xinfo({literal},'main') x
             WHERE x.pk>0 AND upper(trim(x.type))='INTEGER'
             AND EXISTS (SELECT 1 FROM pragma_table_list
                 WHERE schema='main' AND name={literal} AND type='table' AND wr=0)
             AND NOT EXISTS (SELECT 1 FROM pragma_index_list({literal},'main') WHERE origin='pk')"
        );
        Ok(single_row(&self.query(&shape)?).is_some_and(|row| row[0].as_deref() == Some(column)))
    }

    /// PostgreSQL: one-column primary key on an ordinary, non-inherited table
    /// in the scope the page was built from, typed as a built-in integer.
    fn pg_integer_key(&mut self, table: &str, column: &str, target: &str) -> crate::Result<bool> {
        let literal = quote(table, '\'').replace('\\', "\\\\");
        let sql = format!(
            "SELECT n.nspname, a.attname, format_type(a.atttypid, a.atttypmod)
             FROM pg_catalog.pg_class c
             JOIN pg_catalog.pg_namespace n ON c.relnamespace=n.oid
             JOIN pg_catalog.pg_constraint k ON k.conrelid=c.oid AND k.contype='p'
             JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid AND a.attnum=k.conkey[1]
             WHERE n.nspname=current_schema() AND c.relname=E{literal} AND c.relkind='r'
             AND cardinality(k.conkey)=1 AND NOT k.condeferrable AND NOT a.attisdropped
             AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_inherits WHERE c.oid IN (inhrelid,inhparent))"
        );
        Ok(single_row(&self.query(&sql)?).is_some_and(|row| match row {
            [Some(scope), Some(name), Some(ty)] => {
                name == column
                    && PG_INTEGERS.contains(&ty.as_str())
                    && format!("{}.{}", quote(scope, '"'), quote(table, '"')) == target
            }
            _ => false,
        }))
    }

    /// MySQL: the PRIMARY index covers exactly one integer column of a base
    /// table. The caller has already run `verify_mysql_base` against
    /// temporary-table shadowing. ZEROFILL renders padded text and is refused.
    fn mysql_integer_key(&mut self, table: &str, column: &str) -> crate::Result<bool> {
        let sql = format!(
            "SELECT c.column_name, c.column_type,
                 (SELECT count(*) FROM information_schema.statistics s
                  WHERE s.table_schema=c.table_schema AND s.table_name=c.table_name
                  AND s.index_name='PRIMARY')
             FROM information_schema.columns c
             JOIN information_schema.tables t USING(table_schema,table_name)
             JOIN information_schema.statistics p ON p.table_schema=c.table_schema
                 AND p.table_name=c.table_name AND p.column_name=c.column_name
                 AND p.index_name='PRIMARY'
             WHERE BINARY c.table_schema=BINARY database() AND BINARY c.table_name=X'{}'
             AND t.table_type='BASE TABLE'",
            hex(table)
        );
        Ok(single_row(&self.query(&sql)?).is_some_and(|row| match row {
            [Some(name), Some(ty), Some(count)] => {
                name == column && count == "1" && is_mysql_integer(ty)
            }
            _ => false,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn canonical_integers_only() {
        for (text, want) in [
            ("0", Some(0)),
            ("42", Some(42)),
            ("-7", Some(-7)),
            ("9223372036854775807", Some(i64::MAX)),
            ("-9223372036854775807", Some(-i64::MAX)),
        ] {
            assert_eq!(canonical_integer(text), want, "{text}");
        }
        for text in [
            "",
            "-",
            "-0",
            "+1",
            "01",
            "00",
            " 1",
            "1 ",
            "1.0",
            "1e3",
            "0x10",
            "1;drop",
            "９",
            "9223372036854775808",
            "-9223372036854775808",
            "99999999999999999999",
        ] {
            assert_eq!(canonical_integer(text), None, "{text}");
        }
    }

    #[test]
    fn cursor_requires_exact_string_shape() {
        let good = json!({"target":"\"main\".\"t\"","column":"id","value":"5"});
        assert_eq!(
            Cursor::from_json(Some(&good)),
            Some(Cursor {
                target: "\"main\".\"t\"".into(),
                column: "id".into(),
                value: 5
            })
        );
        for bad in [
            json!(null),
            json!("5"),
            json!({"target":"t","column":"id"}),
            json!({"target":"t","column":"id","value":5}),
            json!({"target":"t","column":null,"value":"5"}),
            json!({"target":"t","column":"id","value":"5","extra":"x"}),
            json!({"target":"t","column":"id","value":"5 OR 1=1"}),
        ] {
            assert_eq!(Cursor::from_json(Some(&bad)), None, "{bad}");
        }
        assert_eq!(Cursor::from_json(None), None);
    }

    #[test]
    fn mysql_integer_types() {
        for ty in [
            "int",
            "INT(11)",
            "bigint unsigned",
            "tinyint(1)",
            "mediumint(8) unsigned",
        ] {
            assert!(is_mysql_integer(ty), "{ty}");
        }
        for ty in [
            "decimal(10,0)",
            "int(11) unsigned zerofill",
            "varchar(10)",
            "int()",
            "bit(1)",
            "year",
        ] {
            assert!(!is_mysql_integer(ty), "{ty}");
        }
    }
}
