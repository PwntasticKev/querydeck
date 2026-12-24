//! How exported values look in each file format.
//!
//! CSV matches the in-app grid: every non-NULL value is quoted, NULL is an
//! empty unquoted field, records end with CRLF. It starts with a UTF-8 byte
//! order mark so spreadsheet apps detect the encoding, and text a spreadsheet
//! would run as a formula is prefixed with `'`. Binary values stay the grid's
//! placeholders.
//!
//! JSON and NDJSON never lose a value to a reader that parses numbers as
//! doubles:
//! - NULL is `null` and an empty string is `""`.
//! - Integers are numbers up to 2^53-1 in size, and strings beyond that.
//! - Exact decimals are strings, with their scale kept.
//! - Floating point is a number. NaN and the infinities are strings.
//! - PostgreSQL booleans are `true` and `false`.
//! - Binary, and SQLite text that is not UTF-8, is a string of hex digits
//!   after `\x`.
//! - Everything else (text, dates, UUIDs, JSON columns, arrays) is a string
//!   holding the database's own text.
//!
//! SQL INSERT writes one statement per row, with literals that keep their
//! value whatever the session's escaping settings are.
use crate::browse::Dialect;
use crate::{Result, quote};
use serde::Deserialize;
use std::borrow::Cow;
use std::collections::HashSet;
use std::io::{self, Write};

const BOM: &[u8] = b"\xEF\xBB\xBF";
/// Leading characters that make spreadsheet apps evaluate a cell.
const FORMULA_STARTS: [char; 6] = ['=', '+', '-', '@', '\t', '\r'];
/// Largest integer every JSON reader keeps exact.
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

/// The export formats, with the one place their wire names, file extensions
/// and dialog labels are defined on this side of the bridge.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Format {
    #[default]
    Csv,
    Json,
    Ndjson,
    Insert,
}

impl Format {
    pub fn extension(self) -> &'static str {
        match self {
            Self::Csv => "csv",
            Self::Json => "json",
            Self::Ndjson => "ndjson",
            Self::Insert => "sql",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Csv => "CSV",
            Self::Json => "JSON",
            Self::Ndjson => "NDJSON",
            Self::Insert => "SQL",
        }
    }
}

/// What a server column holds, as far as the output cares.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Kind {
    Text,
    Integer,
    Decimal,
    Float,
    Bool,
    Binary,
}

/// One value on its way to a file. Numbers stay the server's own digits.
#[derive(Debug, PartialEq)]
pub(crate) enum Cell<'a> {
    Null,
    Text(Cow<'a, str>),
    Integer(Cow<'a, str>),
    Decimal(&'a str),
    Float(&'a str),
    Real(f64),
    Bool(bool),
    Binary(Cow<'a, [u8]>),
    /// SQLite text that is not valid UTF-8.
    Broken(&'a [u8]),
}

fn is_json_number(text: &str) -> bool {
    fn digits(text: &str) -> &str {
        text.trim_start_matches(|c: char| c.is_ascii_digit())
    }
    let body = text.strip_prefix('-').unwrap_or(text);
    let mut rest = digits(body);
    let whole = &body[..body.len() - rest.len()];
    if whole.is_empty() || (whole.len() > 1 && whole.starts_with('0')) {
        return false;
    }
    if let Some(fraction) = rest.strip_prefix('.') {
        rest = digits(fraction);
        if rest.len() == fraction.len() {
            return false;
        }
    }
    if let Some(exponent) = rest.strip_prefix(['e', 'E']) {
        let exponent = exponent.strip_prefix(['+', '-']).unwrap_or(exponent);
        rest = digits(exponent);
        if rest.len() == exponent.len() {
            return false;
        }
    }
    rest.is_empty()
}

fn is_safe_integer(text: &str) -> bool {
    is_json_number(text)
        && text
            .strip_prefix('-')
            .unwrap_or(text)
            .parse::<u64>()
            .is_ok_and(|n| n <= MAX_SAFE_INTEGER)
}

fn real_text(value: f64) -> String {
    if value.is_nan() {
        "NaN".into()
    } else if value.is_infinite() {
        if value > 0. { "Infinity" } else { "-Infinity" }.into()
    } else {
        // The shortest text that reads back as the same double.
        format!("{value:?}")
    }
}

fn write_hex(out: &mut impl Write, bytes: &[u8]) -> io::Result<()> {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    for chunk in bytes.chunks(4096) {
        let hex = chunk
            .iter()
            .flat_map(|b| [DIGITS[usize::from(b >> 4)], DIGITS[usize::from(b & 15)]])
            .collect::<Vec<_>>();
        out.write_all(&hex)?;
    }
    Ok(())
}

fn write_json_text(out: &mut impl Write, text: &str) -> io::Result<()> {
    serde_json::to_writer(out, text).map_err(io::Error::from)
}

fn write_json(out: &mut impl Write, cell: &Cell<'_>) -> io::Result<()> {
    match cell {
        Cell::Null => out.write_all(b"null"),
        Cell::Bool(value) => write!(out, "{value}"),
        Cell::Integer(text) if is_safe_integer(text) => out.write_all(text.as_bytes()),
        Cell::Float(text) if is_json_number(text) => out.write_all(text.as_bytes()),
        Cell::Real(value) if value.is_finite() => out.write_all(real_text(*value).as_bytes()),
        Cell::Real(value) => write_json_text(out, &real_text(*value)),
        Cell::Text(text) | Cell::Integer(text) => write_json_text(out, text),
        Cell::Decimal(text) | Cell::Float(text) => write_json_text(out, text),
        Cell::Binary(_) | Cell::Broken(_) => {
            let bytes = match cell {
                Cell::Binary(bytes) => bytes.as_ref(),
                Cell::Broken(bytes) => bytes,
                _ => &[],
            };
            out.write_all(b"\"\\\\x")?;
            write_hex(out, bytes)?;
            out.write_all(b"\"")
        }
    }
}

fn write_sql_text(out: &mut impl Write, dialect: Dialect, text: &str) -> io::Result<()> {
    let quoted = || quote(text, '\'');
    match dialect {
        // SQLite cannot hold NUL in a literal, and a bare CR may be rewritten
        // by tools that normalize line endings.
        Dialect::Sqlite if text.contains(['\0', '\r']) => {
            out.write_all(b"CAST(X'")?;
            write_hex(out, text.as_bytes())?;
            out.write_all(b"' AS TEXT)")
        }
        Dialect::Sqlite => out.write_all(quoted().as_bytes()),
        // E'' strings read backslashes the same way whatever
        // standard_conforming_strings is set to.
        Dialect::Postgres if text.contains('\\') => {
            write!(out, "E{}", quoted().replace('\\', "\\\\"))
        }
        Dialect::Postgres => out.write_all(quoted().as_bytes()),
        // Whether a backslash escapes depends on NO_BACKSLASH_ESCAPES where
        // the file is replayed, so text with one is written as hex.
        Dialect::Mysql if text.contains(['\\', '\0', '\r']) => {
            out.write_all(b"CONVERT(X'")?;
            write_hex(out, text.as_bytes())?;
            out.write_all(b"' USING utf8mb4)")
        }
        // The introducer keeps the bytes as UTF-8 in any client charset.
        Dialect::Mysql if !text.is_ascii() => write!(out, "_utf8mb4{}", quoted()),
        Dialect::Mysql => out.write_all(quoted().as_bytes()),
    }
}

/// One value as an SQL literal for `dialect`.
pub(crate) fn write_literal(
    out: &mut impl Write,
    dialect: Dialect,
    cell: &Cell<'_>,
) -> io::Result<()> {
    match cell {
        Cell::Null => out.write_all(b"NULL"),
        Cell::Bool(value) => write!(out, "{value}"),
        Cell::Text(text) => write_sql_text(out, dialect, text),
        Cell::Integer(text) => write_number(out, dialect, text),
        Cell::Decimal(text) | Cell::Float(text) => write_number(out, dialect, text),
        // Too large for a double, so SQLite reads it back as infinity.
        Cell::Real(value) if value.is_infinite() => {
            out.write_all(if *value > 0. { b"9e999" } else { b"-9e999" })
        }
        Cell::Real(value) => out.write_all(real_text(*value).as_bytes()),
        Cell::Binary(bytes) if dialect == Dialect::Postgres => {
            out.write_all(b"E'\\\\x")?;
            write_hex(out, bytes)?;
            out.write_all(b"'")
        }
        Cell::Binary(bytes) => {
            out.write_all(b"X'")?;
            write_hex(out, bytes)?;
            out.write_all(b"'")
        }
        Cell::Broken(bytes) => {
            out.write_all(b"CAST(X'")?;
            write_hex(out, bytes)?;
            out.write_all(b"' AS TEXT)")
        }
    }
}

/// NaN, infinities and zero-filled numbers are quoted for the server to read.
fn write_number(out: &mut impl Write, dialect: Dialect, text: &str) -> io::Result<()> {
    if is_json_number(text) {
        out.write_all(text.as_bytes())
    } else {
        write_sql_text(out, dialect, text)
    }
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

/// The text the grid shows for a value.
fn display<'a>(cell: &'a Cell<'_>, dialect: Dialect) -> Option<Cow<'a, str>> {
    Some(match cell {
        Cell::Null => return None,
        Cell::Text(text) | Cell::Integer(text) => Cow::Borrowed(text),
        Cell::Decimal(text) | Cell::Float(text) => Cow::Borrowed(text),
        Cell::Real(value) => Cow::Owned(value.to_string()),
        Cell::Bool(value) => Cow::Borrowed(if *value { "t" } else { "f" }),
        Cell::Binary(bytes) if dialect == Dialect::Mysql => match std::str::from_utf8(bytes) {
            Ok(text) => Cow::Borrowed(text),
            Err(_) => Cow::Owned(format!("<{} binary bytes>", bytes.len())),
        },
        Cell::Binary(bytes) => Cow::Owned(format!("[binary · {} bytes]", bytes.len())),
        Cell::Broken(bytes) => String::from_utf8_lossy(bytes),
    })
}

fn write_csv_cell(out: &mut impl Write, cell: Option<&str>) -> io::Result<()> {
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

/// Names for JSON keys: repeated headings, such as two joined id columns,
/// get the first free `_2`, `_3` ending so no value is lost.
fn unique_keys(names: &[String]) -> Vec<String> {
    let taken = names.iter().map(String::as_str).collect::<HashSet<_>>();
    let mut used = HashSet::new();
    names
        .iter()
        .map(|name| {
            let key = if used.contains(name) {
                (2..)
                    .map(|n| format!("{name}_{n}"))
                    .find(|key| !taken.contains(key.as_str()) && !used.contains(key))
                    .unwrap_or_else(|| name.clone())
            } else {
                name.clone()
            };
            used.insert(key.clone());
            key
        })
        .collect()
}

/// Where INSERT statements go, and which result columns they carry.
pub(crate) struct Insert {
    pub(crate) table: String,
    /// `OVERRIDING SYSTEM VALUE`, when the table has identity columns that
    /// otherwise refuse explicit values.
    pub(crate) override_identity: bool,
    /// Generated columns, which the database computes again.
    pub(crate) skip: HashSet<String>,
}

/// Writes one result set in one format. `begin` once, `row` for each row,
/// then `finish`.
pub(crate) struct Writer<W> {
    out: W,
    format: Format,
    dialect: Dialect,
    insert: Option<Insert>,
    /// Text before each cell: a JSON key with its punctuation.
    keys: Vec<Vec<u8>>,
    /// Text before each row's values in an INSERT.
    prefix: String,
    kept: Vec<usize>,
    pub(crate) rows: u64,
}

impl<W: Write> Writer<W> {
    pub(crate) fn new(out: W, format: Format, dialect: Dialect, insert: Option<Insert>) -> Self {
        Self {
            out,
            format,
            dialect,
            insert,
            keys: Vec::new(),
            prefix: String::new(),
            kept: Vec::new(),
            rows: 0,
        }
    }

    pub(crate) fn begin(&mut self, names: &[String]) -> Result<()> {
        self.kept = (0..names.len()).collect();
        match self.format {
            Format::Csv => self.csv_header(names).map_err(write_error),
            Format::Json | Format::Ndjson => {
                self.keys = unique_keys(names)
                    .iter()
                    .enumerate()
                    .map(|(i, key)| {
                        let mut text = vec![if i == 0 { b'{' } else { b',' }];
                        write_json_text(&mut text, key)?;
                        text.push(b':');
                        Ok(text)
                    })
                    .collect::<io::Result<_>>()
                    .map_err(write_error)?;
                if self.format == Format::Json {
                    self.out.write_all(b"[").map_err(write_error)?;
                }
                Ok(())
            }
            Format::Insert => self.insert_prefix(names),
        }
    }

    fn csv_header(&mut self, names: &[String]) -> io::Result<()> {
        self.out.write_all(BOM)?;
        for (i, name) in names.iter().enumerate() {
            if i > 0 {
                self.out.write_all(b",")?;
            }
            write_csv_cell(&mut self.out, Some(name))?;
        }
        self.out.write_all(b"\r\n")
    }

    fn insert_prefix(&mut self, names: &[String]) -> Result<()> {
        let insert = self.insert.as_ref().ok_or("Missing INSERT target.")?;
        self.kept.retain(|&i| !insert.skip.contains(&names[i]));
        let mut seen = HashSet::new();
        if !self.kept.iter().all(|&i| seen.insert(&names[i])) {
            return Err(
                "SQL INSERT needs a different name for every column. Give repeated columns an alias."
                    .into(),
            );
        }
        if self.kept.is_empty() {
            return Err("There are no columns to insert.".into());
        }
        let columns = self
            .kept
            .iter()
            .map(|&i| self.dialect.ident(&names[i]))
            .collect::<Vec<_>>()
            .join(", ");
        let identity = if insert.override_identity {
            " OVERRIDING SYSTEM VALUE"
        } else {
            ""
        };
        self.prefix = format!(
            "INSERT INTO {} ({columns}){identity} VALUES (",
            insert.table
        );
        Ok(())
    }

    pub(crate) fn row(&mut self, cells: &[Cell<'_>]) -> Result<()> {
        self.write_row(cells).map_err(write_error)?;
        self.rows += 1;
        Ok(())
    }

    fn write_row(&mut self, cells: &[Cell<'_>]) -> io::Result<()> {
        let out = &mut self.out;
        match self.format {
            Format::Csv => {
                for (i, cell) in cells.iter().enumerate() {
                    if i > 0 {
                        out.write_all(b",")?;
                    }
                    write_csv_cell(out, display(cell, self.dialect).as_deref())?;
                }
                out.write_all(b"\r\n")
            }
            Format::Json | Format::Ndjson => {
                if self.format == Format::Json {
                    out.write_all(if self.rows == 0 { b"\n" } else { b",\n" })?;
                }
                for (key, cell) in self.keys.iter().zip(cells) {
                    out.write_all(key)?;
                    write_json(out, cell)?;
                }
                out.write_all(if self.format == Format::Json {
                    b"}"
                } else {
                    b"}\n"
                })
            }
            Format::Insert => {
                out.write_all(self.prefix.as_bytes())?;
                for (i, &column) in self.kept.iter().enumerate() {
                    if i > 0 {
                        out.write_all(b", ")?;
                    }
                    write_literal(out, self.dialect, &cells[column])?;
                }
                out.write_all(b");\n")
            }
        }
    }

    pub(crate) fn finish(mut self) -> Result<(W, u64)> {
        if self.format == Format::Json {
            let end: &[u8] = if self.rows == 0 { b"]\n" } else { b"\n]\n" };
            self.out.write_all(end).map_err(write_error)?;
        }
        Ok((self.out, self.rows))
    }
}

pub(crate) fn write_error(e: io::Error) -> String {
    format!("Cannot write the export file. {e}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(value: &str) -> Cell<'_> {
        Cell::Text(value.into())
    }

    fn json(cell: Cell<'_>) -> String {
        let mut out = Vec::new();
        write_json(&mut out, &cell).unwrap();
        String::from_utf8(out).unwrap()
    }

    fn sql(dialect: Dialect, cell: Cell<'_>) -> String {
        let mut out = Vec::new();
        write_literal(&mut out, dialect, &cell).unwrap();
        String::from_utf8(out).unwrap()
    }

    #[test]
    fn csv_cells_are_quoted_and_formulas_neutralized() {
        let mut out = Vec::new();
        let cells = [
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
        ];
        for cell in cells {
            write_csv_cell(&mut out, cell).unwrap();
            out.push(b',');
        }
        assert_eq!(
            String::from_utf8(out).unwrap(),
            ",\"\",\"a\"\"b\",\"'=HYPERLINK(1)\",\"+1\",\"'-x\",\"'@x\",\"'\tx\",\"'\rx\",\"-12.5e3\",\"'-\","
        );
    }

    #[test]
    fn json_keeps_every_value_exact() {
        for (cell, expected) in [
            (Cell::Null, "null"),
            (text(""), r#""""#),
            (text("a\"\\\n\u{1}東京"), r#""a\"\\\n\u0001東京""#),
            (text("[binary · 3 bytes]"), r#""[binary · 3 bytes]""#),
            (Cell::Integer("9007199254740991".into()), "9007199254740991"),
            (
                Cell::Integer("-9007199254740991".into()),
                "-9007199254740991",
            ),
            (
                Cell::Integer("9007199254740992".into()),
                r#""9007199254740992""#,
            ),
            (
                Cell::Integer("18446744073709551615".into()),
                r#""18446744073709551615""#,
            ),
            (Cell::Integer("0042".into()), r#""0042""#),
            (Cell::Decimal("12.50"), r#""12.50""#),
            (Cell::Float("1e+20"), "1e+20"),
            (Cell::Float("NaN"), r#""NaN""#),
            (Cell::Float("-Infinity"), r#""-Infinity""#),
            (Cell::Real(0.1), "0.1"),
            (Cell::Real(1.), "1.0"),
            (Cell::Real(1e300), "1e300"),
            (Cell::Real(f64::INFINITY), r#""Infinity""#),
            (Cell::Bool(true), "true"),
            (Cell::Binary(vec![0, 0xab, 0xff].into()), r#""\\x00abff""#),
            (Cell::Binary(vec![].into()), r#""\\x""#),
            (Cell::Broken(&[0x61, 0xff]), r#""\\x61ff""#),
        ] {
            let written = json(cell);
            assert_eq!(written, expected);
            serde_json::from_str::<serde_json::Value>(&written).unwrap();
        }
    }

    #[test]
    fn json_number_syntax_is_strict() {
        for good in ["0", "-0", "10", "1.5", "-1.5e-7", "1E+9"] {
            assert!(is_json_number(good), "{good}");
        }
        for bad in [
            "", "-", "01", "+1", ".5", "1.", "1e", "1e+", "0x1", "1 ", "NaN",
        ] {
            assert!(!is_json_number(bad), "{bad}");
        }
    }

    #[test]
    fn literals_do_not_depend_on_escape_settings() {
        use Dialect::{Mysql, Postgres, Sqlite};
        let tricky = r"o'k \' \";
        assert_eq!(sql(Sqlite, text(tricky)), r"'o''k \'' \'");
        assert_eq!(sql(Postgres, text(tricky)), r"E'o''k \\'' \\'");
        assert_eq!(
            sql(Mysql, text(tricky)),
            "CONVERT(X'6f276b205c27205c' USING utf8mb4)"
        );
        assert_eq!(sql(Mysql, text("it's")), "'it''s'");
        assert_eq!(sql(Mysql, text("é")), "_utf8mb4'é'");
        assert_eq!(sql(Postgres, text("é")), "'é'");
        assert_eq!(sql(Sqlite, text("a\0b")), "CAST(X'610062' AS TEXT)");
        for dialect in [Sqlite, Postgres, Mysql] {
            assert_eq!(sql(dialect, Cell::Null), "NULL");
            assert_eq!(sql(dialect, text("")), "''");
            assert_eq!(
                sql(dialect, Cell::Integer("18446744073709551615".into())),
                "18446744073709551615"
            );
            assert_eq!(sql(dialect, Cell::Decimal("-0.10")), "-0.10");
            assert_eq!(sql(dialect, Cell::Float("NaN")), "'NaN'");
            assert_eq!(sql(dialect, Cell::Integer("0042".into())), "'0042'");
        }
        let bytes = || Cell::Binary(vec![0, 0x27, 0xff].into());
        assert_eq!(sql(Sqlite, bytes()), "X'0027ff'");
        assert_eq!(sql(Mysql, bytes()), "X'0027ff'");
        assert_eq!(sql(Postgres, bytes()), r"E'\\x0027ff'");
        assert_eq!(sql(Sqlite, Cell::Real(f64::NEG_INFINITY)), "-9e999");
    }

    #[test]
    fn repeated_headings_never_share_a_key() {
        let names = ["a", "a", "a_2", "a", "b"].map(String::from);
        assert_eq!(unique_keys(&names), ["a", "a_3", "a_2", "a_4", "b"]);
    }

    fn written(format: Format, names: &[&str], rows: &[[Cell<'_>; 2]]) -> String {
        let insert = Insert {
            table: "t".into(),
            override_identity: true,
            skip: HashSet::from(["twice".to_owned()]),
        };
        let mut writer = Writer::new(Vec::new(), format, Dialect::Mysql, Some(insert));
        let names = names.iter().map(|n| (*n).to_owned()).collect::<Vec<_>>();
        writer.begin(&names).unwrap();
        for row in rows {
            writer.row(row).unwrap();
        }
        String::from_utf8(writer.finish().unwrap().0).unwrap()
    }

    #[test]
    fn files_are_complete_with_and_without_rows() {
        let rows = [
            [Cell::Integer("1".into()), Cell::Null],
            [Cell::Integer("2".into()), text("x")],
        ];
        let names = ["i`d", "twice"];
        assert_eq!(
            written(Format::Json, &names, &rows),
            "[\n{\"i`d\":1,\"twice\":null},\n{\"i`d\":2,\"twice\":\"x\"}\n]\n"
        );
        assert_eq!(written(Format::Json, &names, &[]), "[]\n");
        assert_eq!(
            written(Format::Ndjson, &names, &rows),
            "{\"i`d\":1,\"twice\":null}\n{\"i`d\":2,\"twice\":\"x\"}\n"
        );
        assert_eq!(written(Format::Ndjson, &names, &[]), "");
        assert_eq!(
            written(Format::Insert, &names, &rows),
            "INSERT INTO t (`i``d`) OVERRIDING SYSTEM VALUE VALUES (1);\n\
             INSERT INTO t (`i``d`) OVERRIDING SYSTEM VALUE VALUES (2);\n"
        );
    }

    #[test]
    fn inserts_refuse_repeated_columns() {
        let insert = Insert {
            table: "t".into(),
            override_identity: false,
            skip: HashSet::new(),
        };
        let mut writer = Writer::new(Vec::new(), Format::Insert, Dialect::Sqlite, Some(insert));
        let repeated = writer.begin(&["id".into(), "id".into()]);
        assert!(repeated.unwrap_err().contains("alias"));
    }
}
