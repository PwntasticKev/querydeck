// Row insert, duplicate and delete. Every statement is rebuilt from typed
// inputs on the session that runs it, values are always bound, and apply only
// runs SQL that matches the preview the user reviewed.
use crate::{Database, Result, err, quote};
use serde::{Deserialize, Serialize};

const STALE: &str = "The table or row no longer matches what was shown. Refresh and review again.";
const CHANGED: &str = "No change saved. The row changed or disappeared. Refresh and try again.";
const INVALID: &str = "This row change is incomplete. Refresh the table and try again.";
const NO_KEY: &str = "Row changes need a table with a primary key.";
const NULL_KEY: &str = "Primary key values cannot be empty.";
const KEY_REQUIRED: &str = "Enter a value for every primary key column.";
const GENERATED: &str = "Generated columns are computed by the database and cannot be set.";
const MIXED: &str =
    "This primary key can contain mixed storage types. Use explicit SQL for this table.";
const UNREADABLE: &str =
    "A value in this row cannot be represented as text. Use explicit SQL for this row.";
const NOTHING: &str = "Nothing to copy. Use insert to add a row with default values.";

type Cell = (String, Option<String>);

#[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum RowKind {
    Insert,
    Duplicate,
    Delete,
}

#[derive(Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct RowChange {
    kind: RowKind,
    target: String,
    fields: Vec<Vec<Option<String>>>,
    #[serde(default)]
    values: Vec<Cell>,
    #[serde(default)]
    original: Vec<Cell>,
}

#[derive(Deserialize, Serialize, PartialEq, Debug)]
#[serde(deny_unknown_fields)]
pub struct Preview {
    stamp: String,
    sql: String,
    params: Vec<Option<String>>,
    warning: String,
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Engine {
    Sqlite,
    Postgres,
    Mysql,
}

#[derive(Debug)]
struct Column<'a> {
    name: &'a str,
    ty: &'a str,
    key: bool,
    generated: bool,
}

impl Engine {
    fn ident(self, name: &str) -> String {
        quote(name, if self == Self::Mysql { '`' } else { '"' })
    }

    fn mark(self, position: usize) -> String {
        match self {
            Self::Postgres => format!("${position}"),
            _ => "?".into(),
        }
    }
}

impl Database {
    fn engine(&self) -> Engine {
        match self {
            Self::Local(_) => Engine::Sqlite,
            Self::Remote(_, true) => Engine::Mysql,
            Self::Remote(_, false) => Engine::Postgres,
        }
    }

    pub fn preview_row(&mut self, table: &str, change: &RowChange) -> Result<Preview> {
        let engine = self.engine();

        let labels = change
            .fields
            .iter()
            .filter_map(|f| f.first().cloned().flatten())
            .collect::<Vec<_>>();
        // Refuses views, inherited tables and shadowing temporary tables.
        let (path, fields, stamp) = self.verified_source(table, &labels)?;
        if path != change.target || fields.truncated || fields.rows != change.fields {
            return Err(STALE.into());
        }
        let generated = self.generated_columns(table)?;
        let columns = describe(&change.fields, &generated)?;
        validate(engine, &columns, change)?;
        if engine == Engine::Sqlite && change.kind != RowKind::Delete {
            for key in columns
                .iter()
                .filter(|c| c.key && cell(&change.values, c.name).is_none())
            {
                if !self.sqlite_rowid_key(table, key.name)? {
                    return Err(KEY_REQUIRED.into());
                }
            }
        }
        if engine == Engine::Mysql
            && change.kind != RowKind::Delete
            && columns
                .iter()
                .any(|c| c.key && cell(&change.values, c.name).is_none())
        {
            self.require_mysql_keys(table, change)?;
        }
        let (sql, params) = statement(engine, &path, &columns, change);
        Ok(Preview {
            stamp,
            sql,
            params,
            warning: warning(change.kind),
        })
    }

    pub fn apply_row(&mut self, table: &str, change: &RowChange, preview: &Preview) -> Result<()> {
        // Rebuild from typed inputs. Never execute SQL supplied in the preview.
        let checked = self.preview_row(table, change)?;
        if checked != *preview {
            return Err(STALE.into());
        }
        let Preview { sql, params, .. } = checked;
        let conn = match self {
            Self::Remote(server, _) => {
                return match server.write(&sql, params)? {
                    1 => Ok(()),
                    _ => Err(CHANGED.into()),
                };
            }
            Self::Local(conn) => conn,
        };
        let tx = conn.savepoint().map_err(err)?;
        let count = tx
            .execute(&sql, rusqlite::params_from_iter(params.iter()))
            .map_err(err)?;
        if count != 1 {
            return Err(CHANGED.into());
        }
        tx.commit().map_err(err)
    }

    // Non-strict MySQL can otherwise invent an implicit key (0 or '').
    fn require_mysql_keys(&mut self, table: &str, change: &RowChange) -> Result<()> {
        let sql = format!(
            "SELECT column_name FROM information_schema.columns
          WHERE BINARY table_schema=BINARY database() AND BINARY table_name=X'{}'
          AND column_key='PRI' AND column_default IS NULL AND extra NOT LIKE '%auto_increment%'
          AND extra NOT LIKE '%STORED GENERATED%'",
            crate::paging::hex(table)
        );
        let grid = self.query(&sql)?;
        if grid.truncated
            || grid.rows.iter().any(|r| {
                r[0].as_deref()
                    .is_none_or(|key| cell(&change.values, key).is_none())
            })
        {
            return Err(KEY_REQUIRED.into());
        }
        Ok(())
    }

    fn generated_columns(&mut self, table: &str) -> Result<Vec<String>> {
        let literal = quote(table, '\'');
        let sql = match self {
            Self::Local(_) => format!(
                "SELECT name FROM pragma_table_xinfo({literal},'main') WHERE hidden IN (2,3)"
            ),
            Self::Remote(_, false) => format!(
                "SELECT a.attname FROM pg_catalog.pg_attribute a
                 JOIN pg_catalog.pg_class c ON a.attrelid=c.oid
                 JOIN pg_catalog.pg_namespace n ON c.relnamespace=n.oid
                 WHERE n.nspname=current_schema() AND c.relname=E{} AND a.attnum>0
                 AND NOT a.attisdropped AND (a.attgenerated<>'' OR a.attidentity='a')",
                literal.replace('\\', "\\\\")
            ),
            Self::Remote(_, true) => {
                let hex = table
                    .as_bytes()
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect::<String>();
                format!(
                    "SELECT column_name FROM information_schema.columns
                     WHERE BINARY table_schema=BINARY database() AND BINARY table_name=X'{hex}'
                     AND (extra LIKE '%VIRTUAL GENERATED%' OR extra LIKE '%STORED GENERATED%')"
                )
            }
        };
        let grid = self.query(&sql)?;
        if grid.truncated {
            return Err("Too many columns to verify this change.".into());
        }
        Ok(grid
            .rows
            .into_iter()
            .filter_map(|row| row.into_iter().next().flatten())
            .collect())
    }
}

fn describe<'a>(
    fields: &'a [Vec<Option<String>>],
    generated: &[String],
) -> Result<Vec<Column<'a>>> {
    fields
        .iter()
        .map(|field| match field.as_slice() {
            [Some(name), ty, key] => Ok(Column {
                name,
                ty: ty.as_deref().unwrap_or_default(),
                key: key.as_deref() == Some("1"),
                generated: generated.contains(name),
            }),
            _ => Err(INVALID.into()),
        })
        .collect()
}

fn cell<'a>(cells: &'a [Cell], name: &str) -> Option<&'a Option<String>> {
    cells.iter().find(|(n, _)| n == name).map(|(_, v)| v)
}

fn unique(cells: &[Cell]) -> bool {
    cells
        .iter()
        .enumerate()
        .all(|(i, (name, _))| cells[..i].iter().all(|(other, _)| other != name))
}

// Placeholders shown in the grid for binary or undecodable values.
fn unreadable(value: &str) -> bool {
    value.starts_with("[binary · ")
        || value.ends_with(" binary bytes>")
        || value.contains('\u{FFFD}')
}

// Untyped and binary SQLite keys do not round-trip through a text grid.
fn mixed_storage(ty: &str) -> bool {
    let ty = ty.trim().to_uppercase();
    ty.is_empty() || ty.contains("BLOB") || ty == "ANY"
}

fn validate(engine: Engine, columns: &[Column], change: &RowChange) -> Result<()> {
    let find = |name: &str| columns.iter().find(|c| c.name == name);
    if !unique(&change.values) || !unique(&change.original) {
        return Err(INVALID.into());
    }
    if change.values.iter().any(|(name, _)| find(name).is_none()) {
        return Err(STALE.into());
    }
    if change
        .values
        .iter()
        .any(|(name, _)| find(name).is_some_and(|c| c.generated))
    {
        return Err(GENERATED.into());
    }
    let keys = columns.iter().filter(|c| c.key).collect::<Vec<_>>();
    if keys.is_empty() {
        return Err(NO_KEY.into());
    }
    match change.kind {
        RowKind::Insert if !change.original.is_empty() => return Err(INVALID.into()),
        RowKind::Insert => {}
        _ => validate_original(engine, columns, &keys, &change.original)?,
    }
    if change.kind == RowKind::Delete {
        return if change.values.is_empty() {
            Ok(())
        } else {
            Err(INVALID.into())
        };
    }
    validate_new_keys(engine, &keys, &change.values)?;
    if change.kind == RowKind::Duplicate
        && copied(columns, change).next().is_none()
        && change.values.is_empty()
    {
        return Err(NOTHING.into());
    }
    Ok(())
}

fn validate_original(
    engine: Engine,
    columns: &[Column],
    keys: &[&Column],
    original: &[Cell],
) -> Result<()> {
    if original.len() != columns.len() || columns.iter().any(|c| cell(original, c.name).is_none()) {
        return Err(STALE.into());
    }
    if keys
        .iter()
        .any(|k| cell(original, k.name).is_none_or(Option::is_none))
    {
        return Err(NULL_KEY.into());
    }
    if original
        .iter()
        .any(|(_, v)| v.as_deref().is_some_and(unreadable))
    {
        return Err(UNREADABLE.into());
    }
    if engine == Engine::Sqlite && keys.iter().any(|k| mixed_storage(k.ty)) {
        return Err(MIXED.into());
    }
    Ok(())
}

fn validate_new_keys(engine: Engine, keys: &[&Column], values: &[Cell]) -> Result<()> {
    if keys
        .iter()
        .any(|k| matches!(cell(values, k.name), Some(None)))
    {
        return Err(NULL_KEY.into());
    }
    // SQLite stores NULL in an omitted key unless it aliases the rowid.
    let omitted = keys.iter().any(|k| cell(values, k.name).is_none());
    let rowid = keys.len() == 1 && keys[0].ty.trim().eq_ignore_ascii_case("INTEGER");
    if engine == Engine::Sqlite && omitted && !rowid {
        return Err(KEY_REQUIRED.into());
    }
    Ok(())
}

fn copied<'a>(
    columns: &'a [Column<'a>],
    change: &'a RowChange,
) -> impl Iterator<Item = &'a Column<'a>> {
    columns
        .iter()
        .filter(move |c| !c.key && !c.generated && cell(&change.values, c.name).is_none())
}

fn warning(kind: RowKind) -> String {
    let effect = match kind {
        RowKind::Insert => "Adds one row.",
        RowKind::Duplicate => {
            "Adds one copy only if the original row still matches every value shown. Keys and generated columns are not copied."
        }
        RowKind::Delete => "Deletes this row only if it still matches every value shown.",
    };
    format!("{effect} Outside a transaction this takes effect immediately.")
}

fn statement(
    engine: Engine,
    path: &str,
    columns: &[Column],
    change: &RowChange,
) -> (String, Vec<Option<String>>) {
    let values = change.values.iter().map(|(_, v)| v.clone());
    match change.kind {
        RowKind::Insert => (insert_sql(engine, path, &change.values), values.collect()),
        RowKind::Delete => {
            let (filter, params) = guard(engine, columns, &change.original, 1);
            let sql = format!("DELETE FROM {path} WHERE {}", single(engine, path, &filter));
            (sql, params)
        }
        RowKind::Duplicate => {
            let (sql, params) = duplicate_sql(engine, path, columns, change);
            (sql, values.chain(params).collect())
        }
    }
}

fn insert_sql(engine: Engine, path: &str, values: &[Cell]) -> String {
    if values.is_empty() {
        return match engine {
            Engine::Mysql => format!("INSERT INTO {path} () VALUES ()"),
            _ => format!("INSERT INTO {path} DEFAULT VALUES"),
        };
    }
    let names = join(values.iter().map(|(n, _)| engine.ident(n)));
    let marks = join((1..=values.len()).map(|i| engine.mark(i)));
    format!("INSERT INTO {path} ({names}) VALUES ({marks})")
}

// Returns the statement and the guard parameters that follow the values.
fn duplicate_sql(
    engine: Engine,
    path: &str,
    columns: &[Column],
    change: &RowChange,
) -> (String, Vec<Option<String>>) {
    // Let the target column infer the parameter type. Explicit casts to
    // varchar(n) can silently truncate a long value on PostgreSQL.
    let set = (1..=change.values.len()).map(|position| engine.mark(position));
    let copy = copied(columns, change).collect::<Vec<_>>();
    let names = join(
        change
            .values
            .iter()
            .map(|(n, _)| engine.ident(n))
            .chain(copy.iter().map(|c| engine.ident(c.name))),
    );
    let select = join(set.chain(copy.iter().map(|c| engine.ident(c.name))));
    let (filter, params) = guard(engine, columns, &change.original, change.values.len() + 1);
    let sql = format!(
        "INSERT INTO {path} ({names}) SELECT {select} FROM {path} WHERE {}",
        single(engine, path, &filter)
    );
    (sql, params)
}

// Matches the complete row as shown, so a changed row affects nothing.
fn guard(
    engine: Engine,
    columns: &[Column],
    original: &[Cell],
    start: usize,
) -> (String, Vec<Option<String>>) {
    let terms = columns.iter().enumerate().map(|(i, column)| {
        let name = engine.ident(column.name);
        let mark = engine.mark(start + i);
        match (engine, column.key) {
            (Engine::Sqlite, true) if column.ty.eq_ignore_ascii_case("INTEGER") => {
                format!("{name} = {mark}")
            }
            (Engine::Postgres, true) => format!("{name} = {mark}"),
            (Engine::Sqlite, _) => format!("{name} COLLATE BINARY IS {mark}"),
            (Engine::Postgres, false) => format!("{name}::text IS NOT DISTINCT FROM {mark}"),
            (Engine::Mysql, _) => format!("CAST({name} AS BINARY) <=> CAST({mark} AS BINARY)"),
        }
    });
    let params = columns
        .iter()
        .map(|c| cell(original, c.name).cloned().flatten())
        .collect();
    (terms.collect::<Vec<_>>().join(" AND "), params)
}

// Limits the statement to one row. PostgreSQL's scalar subquery fails instead
// of touching several rows, including rows inherited from child tables.
fn single(engine: Engine, path: &str, filter: &str) -> String {
    match engine {
        Engine::Postgres => {
            format!("(tableoid, ctid) = (SELECT tableoid, ctid FROM {path} WHERE {filter})")
        }
        Engine::Mysql => format!("{filter} LIMIT 1"),
        Engine::Sqlite => filter.to_owned(),
    }
}

fn join(parts: impl Iterator<Item = String>) -> String {
    parts.collect::<Vec<_>>().join(", ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fields() -> Vec<Vec<Option<String>>> {
        [
            ("id", "integer", "1"),
            ("body", "character varying(20)", "0"),
            ("total", "integer", "0"),
        ]
        .iter()
        .map(|(n, t, k)| vec![Some((*n).into()), Some((*t).into()), Some((*k).into())])
        .collect()
    }

    fn change(kind: RowKind, values: Vec<Cell>) -> RowChange {
        let original = vec![
            ("id".into(), Some("7".into())),
            ("body".into(), None),
            ("total".into(), Some("3".into())),
        ];
        RowChange {
            kind,
            target: "\"public\".\"t\"".into(),
            fields: fields(),
            values,
            original: if kind == RowKind::Insert {
                vec![]
            } else {
                original
            },
        }
    }

    fn build(engine: Engine, change: &RowChange) -> (String, Vec<Option<String>>) {
        let generated = vec!["total".to_owned()];
        let columns = describe(&change.fields, &generated).unwrap();
        validate(engine, &columns, change).unwrap();
        statement(engine, &change.target, &columns, change)
    }

    #[test]
    fn postgres_duplicate_binds_values_and_targets_one_tuple() {
        let (sql, params) = build(
            Engine::Postgres,
            &change(RowKind::Duplicate, vec![("body".into(), Some("x".into()))]),
        );
        assert_eq!(
            sql,
            r#"INSERT INTO "public"."t" ("body") SELECT $1 FROM "public"."t" WHERE (tableoid, ctid) = (SELECT tableoid, ctid FROM "public"."t" WHERE "id" = $2 AND "body"::text IS NOT DISTINCT FROM $3 AND "total"::text IS NOT DISTINCT FROM $4)"#
        );
        assert_eq!(
            params,
            [Some("x".into()), Some("7".into()), None, Some("3".into())]
        );
    }

    #[test]
    fn mysql_delete_compares_bytes_and_limits_to_one_row() {
        let (sql, params) = build(Engine::Mysql, &change(RowKind::Delete, vec![]));
        assert!(sql.starts_with(
            "DELETE FROM \"public\".\"t\" WHERE CAST(`id` AS BINARY) <=> CAST(? AS BINARY)"
        ));
        assert!(sql.ends_with(" LIMIT 1"));
        assert_eq!(sql.matches('?').count(), 3);
        assert_eq!(params.len(), 3);
    }

    #[test]
    fn mysql_insert_without_values_uses_defaults() {
        let (sql, params) = build(Engine::Mysql, &change(RowKind::Insert, vec![]));
        assert_eq!(sql, "INSERT INTO \"public\".\"t\" () VALUES ()");
        assert!(params.is_empty());
    }

    #[test]
    fn generated_columns_and_null_keys_are_refused() {
        let generated = vec!["total".to_owned()];
        let set_generated = change(RowKind::Insert, vec![("total".into(), Some("1".into()))]);
        let columns = describe(&set_generated.fields, &generated).unwrap();
        assert_eq!(
            validate(Engine::Postgres, &columns, &set_generated),
            Err(GENERATED.to_owned())
        );
        let null_key = change(RowKind::Insert, vec![("id".into(), None)]);
        assert_eq!(
            validate(Engine::Mysql, &columns, &null_key),
            Err(NULL_KEY.to_owned())
        );
    }
}
