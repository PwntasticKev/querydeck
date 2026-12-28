//! A control request must complete before a connection worker can start
//! another command. Never retry a cancellation on a different connection.
use mysql::{Conn, Opts, OptsBuilder, prelude::Queryable};
use postgres_native_tls::MakeTlsConnector;
use std::{
    collections::HashMap,
    hash::{BuildHasher, RandomState},
    time::Duration,
};

const WAIT: Duration = Duration::from_secs(6);
pub const UNCERTAIN: &str =
    "Cancellation could not be confirmed. Reconnect before continuing. Check for committed writes.";
pub const INTERRUPTED: &str = "Query interrupted by the server.";
#[derive(Clone)]
pub enum Control {
    Pg(tokio_postgres::CancelToken, native_tls::TlsConnector),
    My(Opts, u32, String),
}
#[derive(Clone, Copy)]
pub enum Delivery {
    NotSent,
    PgSent,
    MyAcknowledged,
    Uncertain,
}

pub struct MysqlSession {
    pub conn: Conn,
    pub control: Control,
    pub(crate) read_only: bool,
    // Declared after conn so it outlives the connection's quit message on drop.
    _tunnel: Option<crate::ssh::Tunnel>,
    // Cancellation connections read the included roots again.
    _roots: Option<crate::rds::BundleFile>,
}
impl MysqlSession {
    pub fn try_connect(builder: OptsBuilder) -> Result<Self, mysql::Error> {
        // Correlation marker, not an authentication token. A connection id
        // alone is ambiguous across restarts, proxies and different servers.
        let marker = format!(
            "{:016x}{:016x}",
            RandomState::new().hash_one(0),
            RandomState::new().hash_one(1)
        );
        let attrs = HashMap::from([("querydeck_session", marker.clone())]);
        let conn = Conn::new(builder.clone().connect_attrs(Some(attrs)))?;
        let opts = builder
            .read_timeout(Some(WAIT))
            .write_timeout(Some(WAIT))
            .tcp_connect_timeout(Some(WAIT))
            .into();
        let control = Control::My(opts, conn.connection_id(), marker);
        Ok(Self {
            conn,
            control,
            read_only: false,
            _tunnel: None,
            _roots: None,
        })
    }

    /// Keeps the SSH tunnel open for as long as this session, including the
    /// cancellation connections that reach the server through it.
    pub fn with_tunnel(self, tunnel: crate::ssh::Tunnel) -> Self {
        Self {
            _tunnel: Some(tunnel),
            ..self
        }
    }

    /// Keeps the included RDS roots on disk for as long as this session.
    pub(crate) fn with_roots(self, roots: Option<crate::rds::BundleFile>) -> Self {
        Self {
            _roots: roots,
            ..self
        }
    }
}
impl Control {
    pub fn send(self) -> (Delivery, crate::Result<()>) {
        match self {
            Self::Pg(token, tls) => {
                let Ok(runtime) = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                else {
                    return (
                        Delivery::NotSent,
                        Err("Could not start cancellation. The query may still be running.".into()),
                    );
                };
                match runtime.block_on(async {
                    tokio::time::timeout(WAIT, token.cancel_query(MakeTlsConnector::new(tls))).await
                }) {
                    Ok(Ok(())) => (Delivery::PgSent, Ok(())),
                    _ => (Delivery::Uncertain, Err(UNCERTAIN.into())),
                }
            }
            Self::My(opts, id, marker) => {
                let Ok(mut conn) = Conn::new(opts) else {
                    return (Delivery::NotSent,Err("Could not open the MySQL cancellation connection. The query may still be running.".into()));
                };
                let found=conn.exec_first::<String,_,_>("SELECT ATTR_VALUE FROM performance_schema.session_account_connect_attrs WHERE PROCESSLIST_ID = ? AND ATTR_NAME = 'querydeck_session'",(id,));
                if !matches!(found,Ok(Some(value)) if value==marker) {
                    return (Delivery::NotSent,Err("MySQL session attributes are unavailable or do not match. The query may still be running.".into()));
                }
                match conn.query_drop(format!("KILL QUERY {id}")) {
                    Ok(()) => (Delivery::MyAcknowledged, Ok(())),
                    Err(mysql::Error::MySqlError(_)) => (
                        Delivery::NotSent,
                        Err("Server refused cancellation. The query may still be running.".into()),
                    ),
                    Err(_) => (Delivery::Uncertain, Err(UNCERTAIN.into())),
                }
            }
        }
    }
}
