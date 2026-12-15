use crate::{Database, Grid, Result, quote};
use serde::{Deserialize, Serialize};
use std::hash::{DefaultHasher, Hash, Hasher};

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum ColumnChange {
    Add {
        name: String,
        #[serde(rename = "type")]
        ty: ColumnType,
    },
    Rename {
        from: String,
        name: String,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ColumnType {
    Text,
    Integer,
    Real,
    Date,
    Boolean,
}

#[derive(Deserialize, Serialize, PartialEq)]
pub(crate) struct Preview {
    sql: String,
    warning: String,
    stamp: String,
}

struct Target {
    scope: String,
    columns: Vec<String>,
    stamp: String,
    remote_fields: Option<Grid>,
}

const NO_TABLE: &str = "Choose a regular base table. Refresh the schema if it changed.";
const STALE: &str = "The table or change no longer matches the preview. Refresh and review again.";

impl Database {
    pub(crate) fn qualified_table(&mut self, table: &str) -> Result<String> {
        let (query, delimiter) = match self {
            Self::Local(_) => {
                return Ok(format!(
                    "{}.{name}",
                    crate::ident("main"),
                    name = crate::ident(table)
                ));
            }
            Self::Remote(_, false) => ("SELECT current_schema()", '"'),
            Self::Remote(_, true) => ("SELECT database()", '`'),
        };
        let grid = self.query(query)?;
        let scope = grid
            .rows
            .first()
            .and_then(|row| row[0].as_deref())
            .ok_or("Select a database and schema first.")?;
        Ok(format!(
            "{}.{}",
            quote(scope, delimiter),
            quote(table, delimiter)
        ))
    }

    /// The page target and its `[name, type, is_key]` fields. Remote engines
    /// read both in one query, so the scope and columns come from the same
    /// moment; with no matching columns it falls back to `qualified_table`.
    pub(crate) fn page_source(&mut self, table: &str) -> Result<(String, Grid)> {
        if matches!(self, Self::Local(_)) {
            return Ok((self.qualified_table(table)?, self.columns(table)?));
        }
        let delimiter = if matches!(self, Self::Remote(_, true)) {
            '`'
        } else {
            '"'
        };
        let sql = self.columns_sql(table, true);
        let Grid {
            columns,
            rows,
            affected,
            truncated,
        } = self.query(&sql)?;
        let scope = rows
            .first()
            .and_then(|row| row.get(3))
            .and_then(|scope| scope.clone());
        let fields = Grid {
            columns: columns.into_iter().take(3).collect(),
            rows: rows
                .into_iter()
                .map(|row| row.into_iter().take(3).collect())
                .collect(),
            affected,
            truncated,
        };
        let name = match scope {
            Some(scope) => format!("{}.{}", quote(&scope, delimiter), quote(table, delimiter)),
            None => self.qualified_table(table)?,
        };
        Ok((name, fields))
    }

    fn column_target(&mut self, table: &str) -> Result<Target> {
        let literal = quote(table, '\'');
        let sql = match self {
            Self::Local(_) => format!(
                "SELECT 'main', x.name, s.sql, v.schema_version
                 FROM main.sqlite_schema s, pragma_table_xinfo({literal},'main') x, pragma_schema_version v
                 WHERE s.name={literal} AND s.type='table' AND s.sql IS NOT NULL
                 AND NOT EXISTS (SELECT 1 FROM temp.sqlite_schema WHERE name={literal} COLLATE NOCASE)
                 AND EXISTS (SELECT 1 FROM pragma_table_list WHERE schema='main' AND name={literal} AND type='table')
                 ORDER BY x.cid"),
            Self::Remote(_,false) => format!(
                "SELECT n.nspname, a.attname, pg_catalog.format_type(a.atttypid,a.atttypmod),
                 CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_constraint k
                    WHERE k.conrelid=c.oid AND k.contype='p' AND a.attnum=ANY(k.conkey))
                    THEN '1' ELSE '0' END,
                 c.oid, c.xmin, a.xmin, current_database()
                 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON c.relnamespace=n.oid
                 JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid
                 WHERE n.nspname=current_schema() AND c.relname=E{} AND c.relkind='r'
                 AND pg_catalog.pg_table_is_visible(c.oid) AND a.attnum>0 AND NOT a.attisdropped
                 AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_inherits WHERE c.oid IN (inhrelid,inhparent))
                 ORDER BY a.attnum", literal.replace('\\',"\\\\")),
            Self::Remote(_,true) => {
                let hex = table.as_bytes().iter().map(|b|format!("{b:02x}")).collect::<String>();
                format!(
                    "SELECT c.table_schema,c.column_name,c.column_type,IF(c.column_key='PRI','1','0'),
                     c.is_nullable,c.column_default,c.extra,c.column_key,c.generation_expression
                     FROM information_schema.columns c JOIN information_schema.tables t USING(table_schema,table_name)
                     WHERE BINARY c.table_schema=BINARY database() AND BINARY c.table_name=X'{hex}' AND t.table_type='BASE TABLE'
                     ORDER BY c.ordinal_position")
            }
        };
        let grid = self.query(&sql)?;
        if grid.truncated {
            return Err("Too many columns to verify this change.".into());
        }
        let scope = grid
            .rows
            .first()
            .and_then(|r| r[0].clone())
            .ok_or(NO_TABLE)?;
        let columns = grid.rows.iter().filter_map(|r| r[1].clone()).collect();
        let mut stamp = DefaultHasher::new();
        // Hash the entire record before separating fields. Both remote
        // projections start with scope, name, type and primary-key flag.
        grid.rows.hash(&mut stamp);
        let remote_fields = matches!(self, Self::Remote(..)).then(|| Grid {
            columns: grid.columns.into_iter().skip(1).take(3).collect(),
            rows: grid
                .rows
                .into_iter()
                .map(|row| row.into_iter().skip(1).take(3).collect())
                .collect(),
            affected: grid.affected,
            truncated: grid.truncated,
        });
        Ok(Target {
            scope,
            columns,
            stamp: format!("{:016x}", stamp.finish()),
            remote_fields,
        })
    }

    pub(crate) fn verify_mysql_base(&mut self, path: &str) -> Result<()> {
        if !matches!(self, Self::Remote(_, true)) {
            return Ok(());
        }
        // MySQL resolves temporary tables even when the schema is qualified.
        let create = self.query(&format!("SHOW CREATE TABLE {path}"))?;
        if !create
            .rows
            .first()
            .and_then(|r| r.get(1))
            .and_then(Option::as_deref)
            .is_some_and(|ddl| ddl.starts_with("CREATE TABLE "))
        {
            return Err(
                "Cannot verify this base table. Check for a temporary table with the same name."
                    .into(),
            );
        }
        Ok(())
    }

    // Check scope and keys on the worker that executed the SELECT.
    pub(crate) fn result_source(
        &mut self,
        table: &str,
        labels: &[String],
    ) -> Result<(String, crate::Grid)> {
        self.verified_source(table, labels)
            .map(|(path, fields, _)| (path, fields))
    }

    pub(crate) fn verified_source(
        &mut self,
        table: &str,
        labels: &[String],
    ) -> Result<(String, crate::Grid, String)> {
        let scope = self.column_target(table)?;
        let delim = if matches!(self, Self::Remote(_, true)) {
            '`'
        } else {
            '"'
        };
        let path = format!("{}.{}", quote(&scope.scope, delim), quote(table, delim));
        self.verify_mysql_base(&path)?;
        // The remote metadata was read with the target and schema stamp, on
        // this request only. Keep SQLite's separate hidden-column handling.
        let fields = match scope.remote_fields {
            Some(fields) => fields,
            None => self.columns(table)?,
        };
        let keys: Vec<_> = fields
            .rows
            .iter()
            .filter(|f| f[2].as_deref() == Some("1"))
            .filter_map(|f| f[0].as_ref())
            .collect();
        if fields.truncated
            || keys.is_empty()
            || keys.iter().any(|name| !labels.contains(name))
            || labels.iter().any(|name| !scope.columns.contains(name))
        {
            return Err("Select all primary keys and only direct columns to edit.".into());
        }
        Ok((path, fields, scope.stamp))
    }

    pub(crate) fn preview_column(&mut self, table: &str, change: &ColumnChange) -> Result<Preview> {
        let mysql = matches!(self, Self::Remote(_, true));
        let delimiter = if mysql { '`' } else { '"' };
        let target = self.column_target(table)?;
        let path = format!(
            "{}.{}",
            quote(&target.scope, delimiter),
            quote(table, delimiter)
        );
        self.verify_mysql_base(&path)?;
        let (clause, consequence) = change.clause(&target.columns, delimiter)?;
        let transaction = if mysql {
            "MySQL can commit pending work before this change, even if it fails. It cannot be rolled back."
        } else {
            "Outside a transaction this takes effect immediately."
        };
        Ok(Preview {
            sql: format!("ALTER TABLE {path} {clause}"),
            warning: format!("{consequence} This can lock the table. {transaction}"),
            stamp: target.stamp,
        })
    }

    pub(crate) fn apply_column(
        &mut self,
        table: &str,
        change: &ColumnChange,
        preview: &Preview,
    ) -> Result<()> {
        // Rebuild SQL from typed inputs. Never execute SQL supplied in the preview.
        let checked = self.preview_column(table, change)?;
        if checked != *preview {
            return Err(STALE.into());
        }
        self.query(&checked.sql)?;
        Ok(())
    }
}

impl ColumnChange {
    fn clause(&self, columns: &[String], delimiter: char) -> Result<(String, &'static str)> {
        let name = match self {
            Self::Add { name, .. } | Self::Rename { name, .. } => name,
        };
        if name.trim() != name
            || name.is_empty()
            || name.len() > 63
            || name.chars().any(char::is_control)
        {
            return Err("Use a column name of 1 to 63 bytes without surrounding spaces or control characters.".into());
        }
        if columns.iter().any(|c| c.eq_ignore_ascii_case(name)) {
            return Err("That column name is already in use.".into());
        }
        let name = quote(name, delimiter);
        match self {
            Self::Add { ty, .. } => {
                let ty = match ty {
                    ColumnType::Text => "TEXT",
                    ColumnType::Integer => "INTEGER",
                    ColumnType::Real if delimiter == '`' => "DOUBLE",
                    ColumnType::Real => "REAL",
                    ColumnType::Date => "DATE",
                    ColumnType::Boolean => "BOOLEAN",
                };
                Ok((
                    format!("ADD COLUMN {name} {ty} NULL"),
                    "Existing rows will have a null value in this column.",
                ))
            }
            Self::Rename { from, .. } => {
                if !columns.contains(from) {
                    return Err(STALE.into());
                }
                let old = quote(from, delimiter);
                Ok((
                    format!("RENAME COLUMN {old} TO {name}"),
                    "Values stay in place. Queries and applications using the old name may break.",
                ))
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn notes() -> Database {
        let mut db = Database::connect(":memory:").unwrap();
        db.query(
            "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT);
            INSERT INTO notes VALUES (1,'keep');
            CREATE VIEW drafts AS SELECT body FROM notes;",
        )
        .unwrap();
        db
    }

    fn add(name: &str) -> ColumnChange {
        ColumnChange::Add {
            name: name.into(),
            ty: ColumnType::Text,
        }
    }

    #[test]
    fn preview_is_read_only_and_apply_uses_quoted_identifiers() {
        let mut db = notes();
        let name = "a\"; drop table notes; --";
        let change = add(name);
        let preview = db.preview_column("notes", &change).unwrap();
        assert_eq!(db.columns("notes").unwrap().rows.len(), 2);
        assert_eq!(
            preview.sql,
            r#"ALTER TABLE "main"."notes" ADD COLUMN "a""; drop table notes; --" TEXT NULL"#
        );
        db.apply_column("notes", &change, &preview).unwrap();
        let rename = ColumnChange::Rename {
            from: name.into(),
            name: "select".into(),
        };
        let preview = db.preview_column("notes", &rename).unwrap();
        db.apply_column("notes", &rename, &preview).unwrap();
        let result = db.query("SELECT * FROM notes").unwrap();
        assert_eq!(result.columns, ["id", "body", "select"]);
        assert_eq!(
            result.rows[0],
            [Some("1".into()), Some("keep".into()), None]
        );
    }

    #[test]
    fn stale_and_mismatched_previews_cannot_execute() {
        let mut db = notes();
        let change = add("memo");
        let preview = db.preview_column("notes", &change).unwrap();
        assert!(db.apply_column("notes", &add("other"), &preview).is_err());
        db.query("ALTER TABLE notes ADD COLUMN extra TEXT").unwrap();
        assert!(db.apply_column("notes", &change, &preview).is_err());
        assert_eq!(db.columns("notes").unwrap().rows.len(), 3);
    }

    #[test]
    fn rejects_views_ambiguous_names_and_arbitrary_types() {
        let mut db = notes();
        assert!(db.preview_column("drafts", &add("new")).is_err());
        for invalid in ["body", "BODY", "", "x\0y", "   "] {
            assert!(db.preview_column("notes", &add(invalid)).is_err());
        }
        assert!(
            serde_json::from_str::<ColumnChange>(
                r#"{"kind":"add","name":"test","type":"integer; drop table notes"}"#
            )
            .is_err()
        );
        db.query("CREATE TEMP TABLE notes (body TEXT)").unwrap();
        assert!(db.preview_column("notes", &add("memo")).is_err());
    }
}
