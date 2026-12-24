//! Server-side filter and sort for table browsing.
//!
//! A browse request names the exact page target it was built from, at most
//! one filter and at most one sort. Column names must match a column the page
//! read for that target, and are always quoted as identifiers. Filter text is
//! rendered as an escaped literal (hex for MySQL) and compared as plain text:
//! `contains` is a literal, case-sensitive substring test with no wildcards.
//! Sorted pages always end with the primary key so ties page deterministically,
//! and every custom browse uses OFFSET paging instead of a seek cursor.
use crate::{Database, Grid, Result, paging::hex, quote};
use serde::Deserialize;

/// Longest accepted filter text, in characters.
pub(crate) const MAX_VALUE_CHARS: usize = 1000;
const STALE: &str =
    "The table or active schema changed. Refresh the table before filtering or sorting.";
const UNKNOWN_COLUMN: &str = "Choose a column from this table. Refresh the table if it changed.";
const TOO_WIDE: &str = "This table has too many columns to filter or sort safely.";
const NUL: &str = "Filter text cannot contain a NUL character.";

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Dialect {
    Sqlite,
    Postgres,
    Mysql,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Op {
    Equals,
    /// Everything except the value. Nulls are kept: excluding one value
    /// should not also hide rows that have no value.
    Notequals,
    Contains,
    Null,
    Notnull,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Filter {
    column: String,
    op: Op,
    #[serde(default)]
    value: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Sort {
    column: String,
    desc: bool,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Browse {
    target: String,
    filter: Option<Filter>,
    sort: Option<Sort>,
}

/// SQL fragments for a custom browse page. Both are built only from
/// validated columns, quoted identifiers and escaped literals.
#[derive(Debug, PartialEq)]
pub(crate) struct Plan {
    pub(crate) filter: Option<String>,
    pub(crate) order: String,
}

impl Dialect {
    pub(crate) fn ident(self, name: &str) -> String {
        quote(name, if self == Self::Mysql { '`' } else { '"' })
    }

    fn literal(self, text: &str) -> String {
        match self {
            Self::Sqlite => quote(text, '\''),
            // E'' strings escape backslashes the same way whatever
            // standard_conforming_strings is set to.
            Self::Postgres => format!("E{}", quote(text, '\'').replace('\\', "\\\\")),
            // Hex literals are immune to NO_BACKSLASH_ESCAPES and charsets.
            Self::Mysql => format!("X'{}'", hex(text)),
        }
    }

    /// The column's value as exactly comparable text.
    fn text(self, column: &str) -> String {
        let c = self.ident(column);
        match self {
            Self::Sqlite => format!("CAST({c} AS TEXT) COLLATE BINARY"),
            Self::Postgres => format!("CAST({c} AS text) COLLATE \"C\""),
            Self::Mysql => format!("CAST(CAST({c} AS CHAR CHARACTER SET utf8mb4) AS BINARY)"),
        }
    }

    fn contains(self, column: &str, needle: &str) -> String {
        let (haystack, needle) = (self.text(column), self.literal(needle));
        match self {
            Self::Sqlite => format!("instr({haystack}, {needle}) > 0"),
            Self::Postgres => format!("strpos({haystack}, {needle}) > 0"),
            Self::Mysql => format!("LOCATE({needle}, {haystack}) > 0"),
        }
    }
}

fn check_column(column: &str, known: &impl Fn(&str) -> bool) -> Result<()> {
    if column.contains('\0') || !known(column) {
        return Err(UNKNOWN_COLUMN.into());
    }
    Ok(())
}

impl Filter {
    fn predicate(&self, dialect: Dialect, known: &impl Fn(&str) -> bool) -> Result<String> {
        check_column(&self.column, known)?;
        if self.value.contains('\0') {
            return Err(NUL.into());
        }
        if self.value.chars().count() > MAX_VALUE_CHARS {
            return Err(format!(
                "Use filter text of at most {MAX_VALUE_CHARS} characters."
            ));
        }
        let column = dialect.ident(&self.column);
        Ok(match self.op {
            Op::Null => format!("{column} IS NULL"),
            Op::Notnull => format!("{column} IS NOT NULL"),
            Op::Equals => format!(
                "{} = {}",
                dialect.text(&self.column),
                dialect.literal(&self.value)
            ),
            Op::Notequals => format!(
                "({} <> {} OR {column} IS NULL)",
                dialect.text(&self.column),
                dialect.literal(&self.value)
            ),
            Op::Contains => dialect.contains(&self.column, &self.value),
        })
    }
}

/// `ORDER BY` for a page: the optional sort column (nulls last in both
/// directions on every engine), then each remaining primary-key column.
/// Returns an empty string when there is nothing to order by.
pub(crate) fn order_by(dialect: Dialect, sort: Option<&Sort>, keys: &[&str]) -> String {
    let sorted = sort.map(|s| {
        let column = dialect.ident(&s.column);
        let direction = if s.desc { "DESC" } else { "ASC" };
        [
            format!("({column} IS NULL)"),
            format!("{column} {direction}"),
        ]
    });
    let ties = keys
        .iter()
        .filter(|key| sort.is_none_or(|s| s.column != **key))
        .map(|key| dialect.ident(key));
    let terms = sorted.into_iter().flatten().chain(ties).collect::<Vec<_>>();
    if terms.is_empty() {
        String::new()
    } else {
        format!("ORDER BY {}", terms.join(","))
    }
}

impl Browse {
    /// Validates the request against the page it targets. `None` means no
    /// filter or sort was asked for, so normal (seek-capable) paging applies.
    pub(crate) fn plan(
        &self,
        target: &str,
        dialect: Dialect,
        fields: &Grid,
        keys: &[&str],
    ) -> Result<Option<Plan>> {
        if self.target != target {
            return Err(STALE.into());
        }
        if self.filter.is_none() && self.sort.is_none() {
            return Ok(None);
        }
        if fields.truncated {
            return Err(TOO_WIDE.into());
        }
        let known = |column: &str| {
            fields
                .rows
                .iter()
                .any(|row| row.first().and_then(Option::as_deref) == Some(column))
        };
        let filter = self
            .filter
            .as_ref()
            .map(|f| f.predicate(dialect, &known))
            .transpose()?;
        if let Some(sort) = &self.sort {
            check_column(&sort.column, &known)?;
        }
        Ok(Some(Plan {
            filter,
            order: order_by(dialect, self.sort.as_ref(), keys),
        }))
    }
}

impl Database {
    pub(crate) fn dialect(&self) -> Dialect {
        match self {
            Self::Local(_) => Dialect::Sqlite,
            Self::Remote(_, true) => Dialect::Mysql,
            Self::Remote(_, false) => Dialect::Postgres,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fields(names: &[&str]) -> Grid {
        Grid {
            rows: names
                .iter()
                .map(|n| vec![Some((*n).into()), Some("TEXT".into()), Some("0".into())])
                .collect(),
            ..Default::default()
        }
    }

    fn browse(value: serde_json::Value) -> Browse {
        serde_json::from_value(value).unwrap()
    }

    fn plan(dialect: Dialect, value: serde_json::Value) -> Result<Option<Plan>> {
        browse(value).plan("t", dialect, &fields(&["id", "na\"me`x", "body"]), &["id"])
    }

    fn filter(column: &str, op: &str, value: &str) -> serde_json::Value {
        json!({"target":"t","filter":{"column":column,"op":op,"value":value}})
    }

    #[test]
    fn rejects_unknown_shapes_ops_and_fields() {
        for bad in [
            json!({"filter":null}),
            json!({"target":"t","extra":1}),
            json!({"target":"t","filter":{"column":"id","op":"like","value":"x"}}),
            json!({"target":"t","filter":{"column":"id","op":"equals","value":1}}),
            json!({"target":"t","filter":{"column":"id","op":"equals","value":"x","raw":"1"}}),
            json!({"target":"t","sort":{"column":"id"}}),
            json!({"target":"t","sort":{"column":"id","desc":"yes"}}),
        ] {
            assert!(
                serde_json::from_value::<Browse>(bad.clone()).is_err(),
                "{bad}"
            );
        }
    }

    #[test]
    fn empty_browse_keeps_normal_paging_but_checks_target() {
        assert_eq!(plan(Dialect::Sqlite, json!({"target":"t"})), Ok(None));
        assert!(plan(Dialect::Sqlite, json!({"target":"u"})).is_err());
        assert!(
            plan(Dialect::Sqlite, filter("id", "null", ""))
                .unwrap()
                .is_some()
        );
    }

    #[test]
    fn rejects_unknown_columns_nul_and_long_values() {
        for value in [
            filter("missing", "equals", "x"),
            filter("ID", "equals", "x"),
            filter("id\0", "equals", "x"),
            filter("id\"; drop table t; --", "contains", "x"),
            filter("id", "equals", "a\0b"),
            filter("id", "contains", &"x".repeat(MAX_VALUE_CHARS + 1)),
            json!({"target":"t","sort":{"column":"nope","desc":false}}),
        ] {
            assert!(plan(Dialect::Postgres, value.clone()).is_err(), "{value}");
        }
        assert!(
            plan(
                Dialect::Sqlite,
                filter("id", "equals", &"é".repeat(MAX_VALUE_CHARS))
            )
            .is_ok()
        );
        let wide = Grid {
            truncated: true,
            ..fields(&["id"])
        };
        assert!(
            browse(filter("id", "null", ""))
                .plan("t", Dialect::Sqlite, &wide, &[])
                .is_err()
        );
    }

    #[test]
    fn literals_are_escaped_per_dialect() {
        let tricky = r"50%_ o'k \' --";
        let sql = |d: Dialect| {
            plan(d, filter("na\"me`x", "contains", tricky))
                .unwrap()
                .unwrap()
                .filter
                .unwrap()
        };
        assert_eq!(
            sql(Dialect::Sqlite),
            r#"instr(CAST("na""me`x" AS TEXT) COLLATE BINARY, '50%_ o''k \'' --') > 0"#
        );
        assert_eq!(
            sql(Dialect::Postgres),
            r#"strpos(CAST("na""me`x" AS text) COLLATE "C", E'50%_ o''k \\'' --') > 0"#
        );
        assert_eq!(
            sql(Dialect::Mysql),
            format!(
                "LOCATE(X'{}', CAST(CAST(`na\"me``x` AS CHAR CHARACTER SET utf8mb4) AS BINARY)) > 0",
                hex(tricky)
            )
        );
        let equals = plan(Dialect::Mysql, filter("id", "equals", ""))
            .unwrap()
            .unwrap();
        assert_eq!(
            equals.filter.unwrap(),
            "CAST(CAST(`id` AS CHAR CHARACTER SET utf8mb4) AS BINARY) = X''"
        );
        let null = plan(Dialect::Postgres, filter("body", "notnull", "ignored"))
            .unwrap()
            .unwrap();
        assert_eq!(null.filter.unwrap(), r#""body" IS NOT NULL"#);
        let other = plan(Dialect::Sqlite, filter("body", "notequals", "x"))
            .unwrap()
            .unwrap();
        assert_eq!(
            other.filter.unwrap(),
            r#"(CAST("body" AS TEXT) COLLATE BINARY <> 'x' OR "body" IS NULL)"#
        );
    }

    #[test]
    fn sorts_break_ties_by_primary_key() {
        let sorted = |d: Dialect, desc: bool| {
            plan(
                d,
                json!({"target":"t","sort":{"column":"body","desc":desc}}),
            )
            .unwrap()
            .unwrap()
            .order
        };
        assert_eq!(
            sorted(Dialect::Sqlite, true),
            r#"ORDER BY ("body" IS NULL),"body" DESC,"id""#
        );
        assert_eq!(
            sorted(Dialect::Mysql, false),
            "ORDER BY (`body` IS NULL),`body` ASC,`id`"
        );
        let by_key = plan(
            Dialect::Sqlite,
            json!({"target":"t","sort":{"column":"id","desc":true}}),
        );
        assert_eq!(
            by_key.unwrap().unwrap().order,
            r#"ORDER BY ("id" IS NULL),"id" DESC"#
        );
        let filtered = plan(Dialect::Sqlite, filter("body", "null", ""))
            .unwrap()
            .unwrap();
        assert_eq!(filtered.order, r#"ORDER BY "id""#);
        assert_eq!(order_by(Dialect::Sqlite, None, &[]), "");
        assert_eq!(
            order_by(Dialect::Postgres, None, &["a", "b"]),
            r#"ORDER BY "a","b""#
        );
    }
}
