use crate::pg_stream::PgSession;
use crate::rds;
use crate::remote_cancel::{INTERRUPTED, MysqlSession};
use crate::ssh::{self, Tunnel};
use crate::{Grid, LIMIT};
use mysql::{Conn, Opts, OptsBuilder, SslOpts, Value, prelude::Queryable};
use std::{fs::File, io::Read, net::IpAddr, path::Path, time::Duration};
use tokio_postgres::{
    Config, SimpleQueryMessage,
    config::{Host, SslMode},
    types::{Format, IsNull, ToSql, Type, private::BytesMut, to_sql_checked},
};
use url::Url;

const TIMEOUT: Duration = Duration::from_secs(10);
// Ask the operating system to notice a network that went away while a session
// is idle or waiting for a reply, instead of after its default two hours.
const KEEPALIVE_IDLE: Duration = Duration::from_secs(30);
const KEEPALIVE_INTERVAL: Duration = Duration::from_secs(10);
const KEEPALIVE_PROBES: u32 = 3;
const MAX_BUNDLE_BYTES: u64 = 4 * 1024 * 1024;
pub(crate) const LOCAL_ONLY: &str = "Disabling TLS is only supported on localhost.";
const CONFLICT: &str = "No change saved. Refresh the row and check its current value.";
const MYSQL_SSH_TLS: &str = "MySQL through SSH can verify TLS only against a CA certificate you choose, because the driver checks the hostname against the local tunnel. Choose the server's CA certificate, or turn off TLS for a database on the SSH server itself.";

pub enum Server {
    Postgres(Box<PgSession>),
    Mysql(Box<MysqlSession>),
}

impl Server {
    pub fn connect(url: &str, ca: Option<&str>, ssh: Option<ssh::Config>) -> Result<Self, String> {
        let parsed = Url::parse(url).map_err(|_| "Invalid database URL.")?;
        if parsed.host_str().is_none() || parsed.fragment().is_some() {
            return Err("Enter a database host and percent-encode special characters.".into());
        }
        match parsed.scheme() {
            "postgres" | "postgresql" => {
                connect_pg(parsed, ca, ssh).map(|c| Self::Postgres(Box::new(c)))
            }
            "mysql" => connect_mysql(parsed, ca, ssh).map(|c| Self::Mysql(Box::new(c))),
            _ => Err("Use a PostgreSQL or MySQL URL.".into()),
        }
    }

    pub(crate) fn read_only(&self) -> bool {
        match self {
            Self::Postgres(pg) => pg.read_only,
            Self::Mysql(my) => my.read_only,
        }
    }

    pub(crate) fn set_read_only(&mut self) {
        match self {
            Self::Postgres(pg) => pg.read_only = true,
            Self::Mysql(my) => my.read_only = true,
        }
    }

    pub fn query(&mut self, sql: &str) -> Result<Grid, String> {
        match self {
            Self::Postgres(client) => pg_query(client, sql),
            Self::Mysql(conn) => mysql_query(&mut conn.conn, sql),
        }
    }

    pub fn edit(
        &mut self,
        table: &str,
        keys: Vec<(String, String)>,
        column: &str,
        old: Option<String>,
        value: Option<String>,
    ) -> Result<(), String> {
        if keys.is_empty() {
            return Err("A primary key is required to edit this row.".into());
        }
        let names = keys.iter().map(|(k, _)| k.as_str()).collect::<Vec<_>>();
        let sql = edit_sql(matches!(self, Self::Postgres(_)), table, column, &names);
        let args = [value, old]
            .into_iter()
            .chain(keys.into_iter().map(|(_, v)| Some(v)))
            .collect();
        if self.write(&sql, args)? != 1 {
            return Err(CONFLICT.into());
        }
        Ok(())
    }

    // Runs one statement with every value bound as text and returns the
    // number of affected rows.
    pub fn write(&mut self, sql: &str, params: Vec<Option<String>>) -> Result<u64, String> {
        match self {
            Self::Postgres(client) => {
                let values: Vec<_> = params.into_iter().map(PgText).collect();
                let refs: Vec<_> = values.iter().map(|v| v as &(dyn ToSql + Sync)).collect();
                client.execute(sql, &refs)
            }
            Self::Mysql(conn) => {
                let values = params.into_iter().map(Value::from).collect::<Vec<_>>();
                let conn = &mut conn.conn;
                conn.exec_drop(sql, values).map_err(|e| e.to_string())?;
                Ok(conn.affected_rows())
            }
        }
    }
}

fn local(host: &str) -> bool {
    host.eq_ignore_ascii_case("localhost")
        || host
            .trim_matches(['[', ']'])
            .parse::<IpAddr>()
            .is_ok_and(|ip| ip.is_loopback())
}

fn parse_roots(pem: &[u8]) -> Result<Vec<native_tls::Certificate>, String> {
    let invalid = "Choose a PEM bundle containing only complete CA certificates.";
    let text = std::str::from_utf8(pem).map_err(|_| invalid)?;
    let count = text.matches("-----BEGIN CERTIFICATE-----").count();
    if count == 0
        || text.matches("-----END CERTIFICATE-----").count() != count
        || text.matches("-----BEGIN ").count() != count
    {
        return Err(invalid.into());
    }
    let roots = native_tls::Certificate::stack_from_pem(pem).map_err(|_| invalid)?;
    if roots.len() != count {
        return Err(invalid.into());
    }
    Ok(roots)
}

fn load_roots(ca: Option<&str>, tls: bool) -> Result<Vec<native_tls::Certificate>, String> {
    let Some(path) = ca else {
        return Ok(Vec::new());
    };
    if !tls {
        return Err("A CA bundle requires TLS. Enable TLS or clear the bundle.".into());
    }
    let path = Path::new(path);
    if !path.is_absolute() {
        return Err("Use an absolute path to a CA bundle.".into());
    }
    let file_error = |e: std::io::Error| format!("Cannot read the CA bundle. {e}");
    let metadata = path.metadata().map_err(file_error)?;
    if !metadata.is_file() || metadata.len() > MAX_BUNDLE_BYTES {
        return Err("Select a regular PEM file up to 4 MiB.".into());
    }
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(file_error)?
        .take(MAX_BUNDLE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(file_error)?;
    if bytes.len() as u64 > MAX_BUNDLE_BYTES {
        return Err("The CA bundle exceeds 4 MiB.".into());
    }
    parse_roots(&bytes)
}

// The database host and port as the SSH server reaches them.
fn ssh_target(url: &Url, default_port: u16) -> Result<(String, u16), String> {
    let host = url.host_str().ok_or("Enter a database host.")?;
    Ok((
        host.trim_start_matches('[')
            .trim_end_matches(']')
            .to_owned(),
        url.port().unwrap_or(default_port),
    ))
}

// Validates the URL before the tunnel starts, so a mistake never costs an
// SSH sign-in.
fn pg_config(url: &Url) -> Result<Config, String> {
    url.as_str()
        .parse::<Config>()
        .map_err(|_| "Invalid PostgreSQL connection options.".into())
}

fn connect_pg(
    mut url: Url,
    ca: Option<&str>,
    ssh: Option<ssh::Config>,
) -> Result<PgSession, String> {
    let checked = pg_config(&url)?;
    let tunnel = match ssh {
        Some(ssh) => {
            if checked.get_hosts().len() != 1 || !checked.get_hostaddrs().is_empty() {
                return Err("Use one database host with an SSH tunnel.".into());
            }
            // Check plaintext policy before any network access.
            if checked.get_ssl_mode() == SslMode::Disable
                && !checked
                    .get_hosts()
                    .iter()
                    .all(|h| matches!(h, Host::Tcp(s) if local(s)))
            {
                return Err(LOCAL_ONLY.into());
            }
            load_roots(ca, checked.get_ssl_mode() != SslMode::Disable)?;
            let (host, port) = ssh_target(&url, 5432)?;
            let tunnel = Tunnel::open(ssh, (&host, port))?;
            // Connect to the tunnel. The original host stays the TLS name.
            url.set_port(Some(tunnel.port()))
                .map_err(|()| "Invalid PostgreSQL URL.")?;
            url.query_pairs_mut().append_pair("hostaddr", "127.0.0.1");
            Some(tunnel)
        }
        None => None,
    };
    let mut config = pg_config(&url)?;
    config
        .connect_timeout(TIMEOUT)
        .keepalives_idle(KEEPALIVE_IDLE)
        .keepalives_interval(KEEPALIVE_INTERVAL)
        .keepalives_retries(KEEPALIVE_PROBES);
    if config.get_ssl_mode() == SslMode::Disable {
        if config.get_hosts().is_empty()
            || !config
                .get_hosts()
                .iter()
                .all(|h| matches!(h, Host::Tcp(s) if local(s)))
            || !config.get_hostaddrs().iter().all(IpAddr::is_loopback)
        {
            return Err(LOCAL_ONLY.into());
        }
    } else {
        config.ssl_mode(SslMode::Require);
    }
    let mut builder = native_tls::TlsConnector::builder();
    let tls_on = config.get_ssl_mode() != SslMode::Disable;
    let included = ca.is_none()
        && tls_on
        && config
            .get_hosts()
            .iter()
            .all(|h| matches!(h, Host::Tcp(s) if rds::covers(s)));
    let roots = if included {
        parse_roots(rds::BUNDLE.as_bytes())?
    } else {
        load_roots(ca, tls_on)?
    };
    for cert in roots {
        builder.add_root_certificate(cert);
    }
    let tls = builder.build().map_err(|e| e.to_string())?;
    PgSession::connect(&config, tls, tunnel).map_err(crate::diagnose::explain)
}

fn connect_mysql(
    mut url: Url,
    ca: Option<&str>,
    ssh: Option<ssh::Config>,
) -> Result<MysqlSession, String> {
    let mut tls = true;
    for (key, value) in url.query_pairs() {
        match (key.as_ref(), value.as_ref()) {
            ("sslmode", "disable") => tls = false,
            ("sslmode", "require") => tls = true,
            _ => {
                return Err(
                    "Supported MySQL URL options are sslmode=require or sslmode=disable.".into(),
                );
            }
        }
    }
    url.set_query(None);
    let opts = Opts::from_url(url.as_str()).map_err(|_| "Invalid MySQL URL.")?;
    if !tls && !local(&opts.get_ip_or_hostname()) {
        return Err(LOCAL_ONLY.into());
    }
    // Validate before connecting. This driver accepts a path and reads
    // all the PEM roots itself when negotiating the TLS connection.
    load_roots(ca, tls)?;
    let included = (tls && ca.is_none() && rds::covers(&opts.get_ip_or_hostname()))
        .then(rds::BundleFile::new)
        .transpose()?;
    let roots = ca
        .map(std::path::PathBuf::from)
        .or_else(|| included.as_ref().map(|file| file.path().to_owned()));
    if ssh.is_some() && tls && roots.is_none() {
        return Err(MYSQL_SSH_TLS.into());
    }
    let ssl = tls.then(|| {
        SslOpts::default()
            .with_root_cert_path(roots)
            // Through a tunnel the driver would compare the certificate with
            // 127.0.0.1. The chain is still verified against the chosen CA,
            // or against Amazon's for an RDS host.
            .with_danger_skip_domain_validation(ssh.is_some())
    });
    let (host, port) = (opts.get_ip_or_hostname().into_owned(), opts.get_tcp_port());
    let builder = OptsBuilder::from_opts(opts)
        .prefer_socket(false)
        .tcp_connect_timeout(Some(TIMEOUT))
        .tcp_keepalive_time_ms(Some(KEEPALIVE_IDLE.as_millis() as u32))
        .ssl_opts(ssl);
    // Windows does not let the driver choose these two.
    #[cfg(target_os = "macos")]
    let builder = builder
        .tcp_keepalive_probe_interval_secs(Some(KEEPALIVE_INTERVAL.as_secs() as u32))
        .tcp_keepalive_probe_count(Some(KEEPALIVE_PROBES));
    let Some(ssh) = ssh else {
        return crate::mysql_reach::connect(builder, &host, port, !tls, TIMEOUT)
            .map(|session| session.with_roots(included));
    };
    // The SSH server resolves the database host, so local address fallback
    // does not apply. Plain text was already limited to localhost above.
    let (host, port) = ssh_target(&url, 3306)?;
    let mut tunnel = Tunnel::open(ssh, (&host, port))?;
    let builder = builder
        .ip_or_hostname(Some("127.0.0.1"))
        .tcp_port(tunnel.port());
    match MysqlSession::try_connect(builder) {
        Ok(session) => Ok(session.with_tunnel(tunnel).with_roots(included)),
        Err(e) => Err(tunnel.diagnose(crate::diagnose::explain(e.to_string()))),
    }
}

// Rows past the cap are dropped as they arrive instead of being collected
// first. Each statement's result replaces the previous one, so a batch shows
// its last statement, and an error anywhere in the batch is returned.
fn pg_query(session: &mut PgSession, sql: &str) -> Result<Grid, String> {
    let mut grid = Grid::default();
    let mut complete = false;
    session.simple_query(sql, |msg| {
        if complete {
            grid = Grid::default();
            complete = false;
        }
        match msg {
            SimpleQueryMessage::RowDescription(cols) => {
                grid.columns = cols.iter().map(|c| c.name().to_owned()).collect();
            }
            SimpleQueryMessage::Row(row) if grid.rows.len() < LIMIT => {
                grid.rows.push(
                    (0..row.len())
                        .map(|i| row.get(i).map(str::to_owned))
                        .collect(),
                );
            }
            SimpleQueryMessage::Row(_) => grid.truncated = true,
            SimpleQueryMessage::CommandComplete(count) => {
                if grid.columns.is_empty() {
                    grid.affected = count;
                }
                complete = true;
            }
            _ => {}
        }
    })?;
    Ok(grid)
}

pub(crate) fn mysql_error(error: mysql::Error) -> String {
    match error {
        mysql::Error::MySqlError(e) if e.code == 1317 => INTERRUPTED.into(),
        e => e.to_string(),
    }
}
fn mysql_query(conn: &mut Conn, sql: &str) -> Result<Grid, String> {
    let mut grid = Grid::default();
    let mut result = conn.query_iter(sql).map_err(mysql_error)?;
    while let Some(set) = result.iter() {
        grid = Grid {
            columns: set
                .columns()
                .as_ref()
                .iter()
                .map(|c| c.name_str().into_owned())
                .collect(),
            affected: set.affected_rows(),
            ..Grid::default()
        };
        for row in set {
            let row = row.map_err(mysql_error)?;
            if grid.rows.len() >= LIMIT {
                grid.truncated = true;
                continue;
            }
            grid.rows
                .push(row.unwrap().into_iter().map(mysql_cell).collect());
        }
    }
    Ok(grid)
}

pub(crate) fn mysql_cell(value: Value) -> Option<String> {
    match value {
        Value::NULL => None,
        Value::Bytes(bytes) => Some(
            String::from_utf8(bytes)
                .unwrap_or_else(|e| format!("<{} binary bytes>", e.as_bytes().len())),
        ),
        other => Some(other.as_sql(false)),
    }
}

// Send server-native text representations in the extended query protocol. The
// server infers the destination type, including numeric, date, UUID and enum.
#[derive(Debug)]
struct PgText(Option<String>);

impl ToSql for PgText {
    fn accepts(_: &Type) -> bool {
        true
    }
    fn encode_format(&self, _: &Type) -> Format {
        Format::Text
    }
    fn to_sql(
        &self,
        _: &Type,
        out: &mut BytesMut,
    ) -> Result<IsNull, Box<dyn std::error::Error + Sync + Send>> {
        match &self.0 {
            Some(data) => {
                out.extend_from_slice(data.as_bytes());
                Ok(IsNull::No)
            }
            None => Ok(IsNull::Yes),
        }
    }
    to_sql_checked!();
}

fn edit_sql(pg: bool, table: &str, column: &str, keys: &[&str]) -> String {
    let delim = if pg { '"' } else { '`' };
    let quote = |s: &str| {
        format!(
            "{delim}{}{delim}",
            s.replace(delim, &format!("{delim}{delim}"))
        )
    };
    // The caller resolves and quotes both schema and table on this session.
    let column = quote(column);
    if pg {
        let filters = keys
            .iter()
            .enumerate()
            .map(|(i, k)| format!("{} = ${}", quote(k), i + 3))
            .collect::<Vec<_>>()
            .join(" AND ");
        // A scalar subquery refuses ambiguous keys, including inherited rows.
        format!(
            "UPDATE {table} SET {column} = $1 WHERE {column} IS NOT DISTINCT FROM $2 AND (tableoid, ctid) = (SELECT tableoid, ctid FROM {table} WHERE {filters})"
        )
    } else {
        let filters = keys
            .iter()
            .map(|k| format!("CAST({} AS BINARY) = CAST(? AS BINARY)", quote(k)))
            .collect::<Vec<_>>()
            .join(" AND ");
        format!(
            "UPDATE {table} SET {column} = ? WHERE CAST({column} AS BINARY) <=> CAST(? AS BINARY) AND {filters} LIMIT 1"
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pg_edit_binds_composite_keys_and_guards_the_previous_value() {
        let sql = edit_sql(true, r#""order""items""#, "name", &["user", "line"]);
        assert!(sql.starts_with(r#"UPDATE "order""items" SET "name" = $1"#));
        assert!(sql.contains("IS NOT DISTINCT FROM $2"));
        assert!(sql.ends_with(r#"WHERE "user" = $3 AND "line" = $4)"#));
    }

    #[test]
    fn mysql_edit_quotes_identifiers_and_uses_null_safe_comparison() {
        let sql = edit_sql(false, "`order``items`", "name", &["user", "line"]);
        assert!(sql.starts_with("UPDATE `order``items` SET `name` = ?"));
        assert!(sql.contains("<=>"));
        assert_eq!(sql.matches('?').count(), 4);
        assert!(sql.ends_with("LIMIT 1"));
    }

    #[test]
    fn remote_plaintext_is_rejected_before_connecting() {
        for scheme in ["postgres", "mysql"] {
            let url = format!("{scheme}://db.example.org/demo?sslmode=disable");
            assert_eq!(
                Server::connect(&url, None, None).err().as_deref(),
                Some(LOCAL_ONLY)
            );
        }
    }

    #[test]
    fn a_requested_ca_must_be_valid_before_network_access() {
        for scheme in ["postgres", "mysql"] {
            let url = format!("{scheme}://localhost/demo?sslmode=require");
            let bad_path = Server::connect(&url, Some("relative.pem"), None)
                .err()
                .unwrap();
            assert!(bad_path.contains("absolute"), "{bad_path}");
            let disabled = format!("{scheme}://localhost/demo?sslmode=disable");
            let conflict = Server::connect(&disabled, Some("/unused.pem"), None)
                .err()
                .unwrap();
            assert!(conflict.contains("requires TLS"), "{conflict}");
        }
    }

    #[test]
    fn mysql_through_ssh_needs_a_ca_except_for_rds_hosts() {
        let connect = |host: &str| {
            // Port 1 on loopback refuses, so an accepted host stops at SSH.
            let ssh: ssh::Request = serde_json::from_value(serde_json::json!({
                "host": "127.0.0.1", "port": 1, "user": "nobody", "auth": "agent",
            }))
            .unwrap();
            let url = format!("mysql://demo@{host}/demo?sslmode=require");
            Server::connect(&url, None, Some(ssh.validate().unwrap()))
                .err()
                .unwrap()
        };
        assert_eq!(connect("db.example.org"), MYSQL_SSH_TLS);
        let rds = connect("main.c0example.us-east-1.rds.amazonaws.com");
        assert_ne!(rds, MYSQL_SSH_TLS);
    }

    #[test]
    fn the_included_rds_bundle_parses() {
        assert!(parse_roots(rds::BUNDLE.as_bytes()).unwrap().len() > 100);
    }

    #[test]
    fn empty_and_unrelated_files_are_not_ca_bundles() {
        assert!(parse_roots(b"").is_err());
        assert!(parse_roots(b"Not a certificate").is_err());
        assert!(parse_roots(b"-----BEGIN CERTIFICATE-----\nabc\n").is_err());
    }
}
