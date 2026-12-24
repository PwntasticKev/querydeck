//! Read only connections.
//!
//! The database does the enforcing. SQLite opens the file without write
//! access. PostgreSQL and MySQL sessions default every transaction to READ
//! ONLY, which is a session setting that SQL can turn off again. So on every
//! engine a script is also checked before anything is sent: only statement
//! kinds that read are let through, along with session and transaction
//! statements that keep the default. On servers the default is set again and
//! verified before each script, so a change that slips past the check does
//! not outlive one run.
//!
//! This is a safeguard against mistakes, not a security boundary. A function
//! the server lets a read only transaction call can still have effects
//! elsewhere. Only a database role without write access rules that out.
use crate::{Database, Result, browse::Dialect};

const TURN_OFF: &str = "To make changes, disconnect and turn off Read only under Edit connection.";
const CHANGE: &str = "This connection is read only, so the change was refused.";
const HIDDEN: &str = "This connection is read only, and MySQL can run the text inside a /*! */ comment. Remove the comment to run this. Nothing was sent to the database.";
const UNSUPPORTED: &str = "This server did not accept a read only session, so QueryDeck did not connect. Turn off Read only to connect anyway.";
const ESCAPED: &str = "This session's transaction allows writes although the connection is read only. Roll it back or reconnect. Your SQL was not sent.";
const MEMORY: &str =
    "An in-memory database starts empty, so it cannot be read only. Turn off Read only.";
const MISSING: &str =
    "Read only opens an existing SQLite file and cannot create one. Check the path.";

// Each batch ends with one row that says whether both the session default
// and the transaction it runs in are read only.
const PG_ENFORCE: &str = "SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY; SELECT CASE WHEN current_setting('default_transaction_read_only') = 'on' AND current_setting('transaction_read_only') = 'on' THEN '1' ELSE '0' END";
const MYSQL_ENFORCE: &str =
    "SET SESSION TRANSACTION READ ONLY; SELECT @@session.transaction_read_only";
// MariaDB and MySQL before 5.7.20 only have the older name.
const MARIADB_ENFORCE: &str = "SET SESSION TRANSACTION READ ONLY; SELECT @@session.tx_read_only";

/// An SQLite connection and whether the user asked for it to be read only.
/// SQLite cannot tell: it also reports a file it lacks permission to write.
pub struct LocalFile {
    conn: rusqlite::Connection,
    read_only: bool,
}

impl LocalFile {
    pub(crate) fn new(conn: rusqlite::Connection, read_only: bool) -> Self {
        Self { conn, read_only }
    }
}

impl std::ops::Deref for LocalFile {
    type Target = rusqlite::Connection;
    fn deref(&self) -> &Self::Target {
        &self.conn
    }
}

impl std::ops::DerefMut for LocalFile {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.conn
    }
}

impl Database {
    pub(crate) fn open_read_only_file(path: &str) -> Result<rusqlite::Connection> {
        if path == ":memory:" {
            return Err(MEMORY.into());
        }
        if !std::path::Path::new(path).exists() {
            return Err(MISSING.into());
        }
        rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|e| format!("Cannot open this SQLite file read only. {e}"))
    }

    /// Whether the user asked for a read only connection.
    pub(crate) fn is_read_only(&self) -> bool {
        match self {
            Self::Local(file) => file.read_only,
            Self::Remote(server, _) => server.read_only(),
        }
    }

    /// Switches a new server session to read only, or fails if the server
    /// does not confirm it.
    pub(crate) fn begin_read_only(&mut self) -> Result<()> {
        if !self.enforce()? {
            return Err(UNSUPPORTED.into());
        }
        if let Self::Remote(server, _) = self {
            server.set_read_only();
        }
        Ok(())
    }

    /// Row, cell and column changes, which QueryDeck writes itself.
    pub(crate) fn refuse_change(&self) -> Result<()> {
        if self.is_read_only() {
            return Err(format!("{CHANGE} {TURN_OFF}"));
        }
        Ok(())
    }

    /// Checks a script the user wrote, before any of it is sent.
    pub(crate) fn guard_script(&mut self, sql: &str) -> Result<()> {
        if !self.is_read_only() {
            return Ok(());
        }
        check(sql, self.dialect())?;
        if matches!(self, Self::Local(_)) || self.enforce()? {
            return Ok(());
        }
        Err(ESCAPED.into())
    }

    // The first pass can run in a transaction that began before the default
    // was restored, so the second one decides.
    fn enforce(&mut self) -> Result<bool> {
        for _ in 0..2 {
            let reply = if self.dialect() == Dialect::Mysql {
                self.query(MYSQL_ENFORCE)
                    .or_else(|_| self.query(MARIADB_ENFORCE))
            } else {
                self.query(PG_ENFORCE)
            };
            let grid = match reply {
                Ok(grid) => grid,
                // A failed transaction runs nothing until it is rolled back.
                Err(e) if e == crate::pg_stream::IN_FAILED_TRANSACTION => return Ok(true),
                Err(e) => return Err(e),
            };
            let on = grid.rows.first().and_then(|row| row.first()).cloned();
            if on.flatten().as_deref() == Some("1") {
                return Ok(true);
            }
        }
        Ok(false)
    }
}

#[derive(Debug, PartialEq)]
enum Token {
    /// An unquoted word, in lower case.
    Word(String),
    /// The contents of a string, a quoted name or a dollar-quoted body.
    Quoted(String),
    Symbol(char),
}

impl Token {
    fn is(&self, word: &str) -> bool {
        matches!(self, Self::Word(w) if w == word)
    }

    /// Mentions the setting this safeguard relies on.
    fn names_setting(&self) -> bool {
        match self {
            Self::Word(text) | Self::Quoted(text) => {
                let text = text.to_ascii_lowercase();
                text.contains("transaction_read_only") || text.contains("tx_read_only")
            }
            Self::Symbol(_) => false,
        }
    }
}

const PG: &[&str] = &[
    "select",
    "with",
    "table",
    "values",
    "explain",
    "show",
    "set",
    "reset",
    "begin",
    "start",
    "commit",
    "end",
    "rollback",
    "abort",
    "savepoint",
    "release",
    "declare",
    "fetch",
    "move",
    "close",
    "prepare",
    "execute",
    "deallocate",
];
const MYSQL: &[&str] = &[
    "select",
    "with",
    "table",
    "values",
    "explain",
    "describe",
    "desc",
    "show",
    "set",
    "use",
    "help",
    "begin",
    "start",
    "commit",
    "rollback",
    "savepoint",
    "release",
];
const SQLITE: &[&str] = &[
    "select",
    "with",
    "values",
    "explain",
    "pragma",
    "attach",
    "detach",
    "begin",
    "commit",
    "end",
    "rollback",
    "savepoint",
    "release",
];

/// Refuses the whole script if any statement in it could write, or could turn
/// read only off.
fn check(sql: &str, dialect: Dialect) -> Result<()> {
    for tokens in statements(sql, dialect)? {
        if let Some(what) = refused(&tokens, dialect) {
            return Err(format!(
                "This connection is read only, so {what} was refused. Nothing was sent to the database. {TURN_OFF}"
            ));
        }
    }
    Ok(())
}

fn refused(tokens: &[Token], dialect: Dialect) -> Option<String> {
    let start = tokens
        .iter()
        .position(|t| *t != Token::Symbol('('))
        .unwrap_or(0);
    // Nothing else can begin a statement, so the database reports the error.
    let Some(Token::Word(kind)) = tokens.get(start) else {
        return None;
    };
    let allowed = match dialect {
        Dialect::Postgres => PG,
        Dialect::Mysql => MYSQL,
        Dialect::Sqlite => SQLITE,
    };
    let name = kind.to_uppercase();
    if !allowed.contains(&kind.as_str()) {
        return Some(name);
    }
    if dialect == Dialect::Sqlite {
        return None;
    }
    let has = |word: &str| tokens.iter().any(|t| t.is(word));
    let next = tokens.get(start + 1);
    let next_is = |word: &str| next.is_some_and(|t| t.is(word));
    let read_write = tokens
        .windows(2)
        .any(|pair| pair[0].is("read") && pair[1].is("write"));
    let setting = tokens.iter().any(Token::names_setting);
    let off = match kind.as_str() {
        "set" => read_write || setting,
        "begin" | "start" => read_write,
        "reset" => next_is("all") || setting,
        // Reading the setting is fine. Changing it through a function is not.
        _ => has("set_config") && setting,
    };
    if off {
        return Some("a statement that can turn read only off".into());
    }
    let unsafe_form = match (dialect, kind.as_str()) {
        (Dialect::Postgres, "commit" | "rollback") if next_is("prepared") => true,
        (Dialect::Postgres, "prepare") if next_is("transaction") => true,
        (Dialect::Mysql, "start") if !next_is("transaction") => true,
        // These reach past this session.
        (Dialect::Mysql, "set") => ["global", "persist", "persist_only", "password", "default"]
            .iter()
            .any(|word| has(word)),
        (Dialect::Mysql, _) if has("outfile") || has("dumpfile") => {
            return Some("writing a file on the server".into());
        }
        _ => false,
    };
    unsafe_form.then(|| match next {
        Some(Token::Word(word)) => format!("{name} {}", word.to_uppercase()),
        _ => name,
    })
}

/// Splits a script into statements without its comments. Quoting follows each
/// engine's defaults, so a session that changed them can be misread. The
/// database's own setting still applies then.
fn statements(sql: &str, dialect: Dialect) -> Result<Vec<Vec<Token>>> {
    let mysql = dialect == Dialect::Mysql;
    let postgres = dialect == Dialect::Postgres;
    let mut found = Vec::new();
    let mut tokens = Vec::new();
    let mut rest = sql;
    while let Some(c) = rest.chars().next() {
        let after = &rest[c.len_utf8()..];
        if c.is_whitespace() {
            rest = after;
        } else if line_comment(rest, mysql) {
            rest = rest.split_once('\n').map_or("", |(_, tail)| tail);
        } else if rest.starts_with("/*") {
            if mysql && (rest.starts_with("/*!") || rest.starts_with("/*M!")) {
                return Err(HIDDEN.into());
            }
            rest = skip_comment(rest, postgres);
        } else if c == '\'' || c == '"' || (c == '`' && !postgres) {
            let (text, tail) = quoted(after, c, mysql && c != '`');
            tokens.push(Token::Quoted(text));
            rest = tail;
        } else if c == '[' && dialect == Dialect::Sqlite {
            let (name, tail) = after.split_once(']').unwrap_or((after, ""));
            tokens.push(Token::Quoted(name.to_owned()));
            rest = tail;
        } else if let Some((body, tail)) = postgres.then(|| dollar_quoted(rest)).flatten() {
            tokens.push(Token::Quoted(body.to_owned()));
            rest = tail;
        } else if in_word(c) {
            let end = rest.find(|c| !in_word(c)).unwrap_or(rest.len());
            let (word, tail) = rest.split_at(end);
            rest = tail;
            if postgres && word.eq_ignore_ascii_case("e") && tail.starts_with('\'') {
                let (text, tail) = quoted(&tail[1..], '\'', true);
                tokens.push(Token::Quoted(text));
                rest = tail;
            } else {
                tokens.push(Token::Word(word.to_lowercase()));
            }
        } else {
            if c == ';' {
                found.push(std::mem::take(&mut tokens));
            } else {
                tokens.push(Token::Symbol(c));
            }
            rest = after;
        }
    }
    found.push(tokens);
    found.retain(|statement| !statement.is_empty());
    Ok(found)
}

fn in_word(c: char) -> bool {
    c.is_alphanumeric() || c == '_' || c == '$' || !c.is_ascii()
}

// MySQL needs a space after the dashes. Without one they are two minus signs.
fn line_comment(rest: &str, mysql: bool) -> bool {
    if mysql && rest.starts_with('#') {
        return true;
    }
    rest.strip_prefix("--").is_some_and(|tail| {
        !mysql
            || tail
                .chars()
                .next()
                .is_none_or(|c| c.is_whitespace() || c.is_control())
    })
}

fn skip_comment(rest: &str, nested: bool) -> &str {
    let mut depth = 0;
    let mut at = 0;
    while at < rest.len() {
        if rest[at..].starts_with("*/") {
            at += 2;
            depth -= 1;
            if depth == 0 {
                return &rest[at..];
            }
        } else if rest[at..].starts_with("/*") && (nested || depth == 0) {
            at += 2;
            depth += 1;
        } else {
            at += rest[at..].chars().next().map_or(1, char::len_utf8);
        }
    }
    ""
}

/// The text up to the closing quote and what follows it. A doubled quote
/// stands for itself.
fn quoted(rest: &str, quote: char, backslash: bool) -> (String, &str) {
    let mut text = String::new();
    let mut chars = rest.char_indices();
    while let Some((at, c)) = chars.next() {
        if c == '\\' && backslash {
            text.extend(chars.next().map(|(_, c)| c));
        } else if c != quote {
            text.push(c);
        } else if rest[at + 1..].starts_with(quote) {
            chars.next();
            text.push(quote);
        } else {
            return (text, &rest[at + 1..]);
        }
    }
    (text, "")
}

/// `$$body$$` or `$tag$body$tag$`.
fn dollar_quoted(rest: &str) -> Option<(&str, &str)> {
    let tag = rest.strip_prefix('$')?.split_once('$')?.0;
    if tag.starts_with(|c: char| c.is_ascii_digit()) || !tag.chars().all(in_word) {
        return None;
    }
    let mark = &rest[..tag.len() + 2];
    let body = &rest[mark.len()..];
    Some(body.split_once(mark).unwrap_or((body, "")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use Dialect::{Mysql, Postgres, Sqlite};

    fn passes(dialect: Dialect, scripts: &[&str]) {
        for sql in scripts {
            assert_eq!(check(sql, dialect), Ok(()), "{dialect:?} {sql}");
        }
    }

    fn refuses(dialect: Dialect, scripts: &[&str]) {
        for sql in scripts {
            let error = check(sql, dialect).expect_err(sql);
            assert!(error.contains("read only"), "{error}");
            assert!(error.contains("Nothing was sent"), "{error}");
        }
    }

    #[test]
    fn reads_pass_on_every_engine() {
        for dialect in [Sqlite, Postgres, Mysql] {
            passes(
                dialect,
                &[
                    "",
                    ";;",
                    "-- nothing here",
                    "select 'delete from t; drop table t'",
                    "/* update t */ SELECT 1;",
                    "(select 1) union (select 2)",
                    "with q as (select 1) select * from q",
                    "begin; select 1; rollback",
                    "explain select 1",
                ],
            );
        }
        passes(
            Postgres,
            &["show transaction_read_only", "set search_path = a"],
        );
        passes(
            Postgres,
            &["select current_setting('transaction_read_only')"],
        );
        passes(Postgres, &["select $$ ; delete from t $$, $a$ ' $a$, $1"]);
        passes(Postgres, &[r"select 'a\'; commit", "begin read only"]);
        passes(Mysql, &["set @x = 1", "use other", "start transaction"]);
        passes(Mysql, &[r"select 'it\'s; drop table t'", "select 1 --1"]);
        passes(Sqlite, &["pragma table_info(t)", "select [a;b] from t"]);
    }

    #[test]
    fn writes_are_refused_wherever_they_are_in_a_script() {
        for dialect in [Sqlite, Postgres, Mysql] {
            refuses(
                dialect,
                &[
                    "insert into t values (1)",
                    "UPDATE t SET a = 1",
                    "delete from t",
                    "create table t (a int)",
                    "alter table t add b int",
                    "drop table t",
                    "select 1; drop table t",
                    "select ';' /* ; */; -- ;\n delete from t",
                    "vacuum into '/tmp/copy.db'",
                ],
            );
        }
        refuses(Postgres, &["copy t to '/tmp/t'", "do $$ begin end $$"]);
        refuses(Postgres, &["select /* /* */ ' */ 1; truncate t; --'"]);
        refuses(Postgres, &[r"select E'\'; '; truncate t; --'"]);
        refuses(Postgres, &["call p()", "refresh materialized view v"]);
        refuses(Mysql, &["call p()", "load data infile 'x' into table t"]);
        refuses(Mysql, &["select \"a\\\"; \"; delete from t; -- \""]);
        refuses(Mysql, &["prepare s from 'delete from t'", "do sleep(1)"]);
        refuses(Mysql, &["select 1 --1\n; delete from t"]);
    }

    #[test]
    fn statements_that_turn_read_only_off_are_refused() {
        refuses(
            Postgres,
            &[
                "set default_transaction_read_only = off",
                "SET SESSION CHARACTERISTICS AS TRANSACTION READ/**/WRITE",
                "set \"transaction_read_only\" to off",
                "begin read write",
                "start transaction isolation level serializable, read write",
                "reset all",
                "reset default_transaction_read_only",
                "discard all",
                "select set_config('default_transaction_read_only', 'off', false)",
                "commit prepared 'other'",
            ],
        );
        refuses(
            Mysql,
            &[
                "set session transaction read write",
                "set @@session.transaction_read_only = 0",
                "set tx_read_only = 0",
                "start transaction read write",
                "set global read_only = 0",
                "set @@global.max_connections = 5",
                "set password = 'x'",
                "start replica",
                "select 1 into outfile '/tmp/x'",
                "/*! delete from t */",
                "select 1 /*M! into outfile 'x' */",
            ],
        );
    }

    #[test]
    fn unfinished_text_never_panics() {
        for dialect in [Sqlite, Postgres, Mysql] {
            for sql in [
                "'", "'a\\", "\"é", "/* é", "$", "$a", "$é$x", "`", "[", "--", "e'",
            ] {
                let _ = check(sql, dialect);
            }
        }
    }
}
