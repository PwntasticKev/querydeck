//! Keep a single PostgreSQL session on the connection's existing worker.
//! Drive the socket and the current request together. A simple query can
//! then consume one message at a time without collecting the entire result.
use futures_util::{
    TryStreamExt,
    future::{Either, select},
};
use native_tls::TlsConnector;
use postgres_native_tls::MakeTlsConnector;
use std::{
    future::Future,
    pin::{Pin, pin},
};
use tokio::runtime::{Builder, Runtime};
use tokio_postgres::{
    Client, Config, Error, SimpleQueryMessage,
    types::{ToSql, Type},
};

type Driver = Pin<Box<dyn Future<Output = Result<(), Error>> + Send>>;

pub struct PgSession {
    pub(crate) control: crate::remote_cancel::Control,
    pub(crate) read_only: bool,
    runtime: Runtime,
    driver: Option<Driver>,
    client: Option<Client>,
    // Declared last so it outlives the Terminate message sent on drop.
    _tunnel: Option<crate::ssh::Tunnel>,
}

pub(crate) const IN_FAILED_TRANSACTION: &str =
    "current transaction is aborted, commands ignored until end of transaction block";

fn pg_error(e: Error) -> String {
    if e.code() == Some(&tokio_postgres::error::SqlState::IN_FAILED_SQL_TRANSACTION) {
        return IN_FAILED_TRANSACTION.into();
    }
    if e.code() == Some(&tokio_postgres::error::SqlState::QUERY_CANCELED)
        && e.as_db_error()
            .is_some_and(|e| e.message() == "canceling statement due to user request")
    {
        return crate::remote_cancel::INTERRUPTED.into();
    }
    e.as_db_error()
        .map(|db| db.message().to_string())
        .unwrap_or_else(|| e.to_string())
}

impl PgSession {
    pub fn connect(
        config: &Config,
        tls: TlsConnector,
        mut tunnel: Option<crate::ssh::Tunnel>,
    ) -> Result<Self, String> {
        let runtime = Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| format!("Cannot start the PostgreSQL driver. {e}"))?;
        let (client, connection) = runtime
            .block_on(config.connect(MakeTlsConnector::new(tls.clone())))
            .map_err(|e| match tunnel.as_mut() {
                Some(tunnel) => tunnel.diagnose(pg_error(e)),
                None => pg_error(e),
            })?;
        Ok(Self {
            // Cancellation reaches the server through the same tunnel.
            control: crate::remote_cancel::Control::Pg(client.cancel_token(), tls),
            read_only: false,
            runtime,
            driver: Some(Box::pin(connection)),
            client: Some(client),
            _tunnel: tunnel,
        })
    }

    /// False once the connection has ended. A silent end shows up only when
    /// something is next sent.
    pub fn is_open(&self) -> bool {
        self.driver.is_some()
    }

    /// Whether the server replies to an empty request in time. A session that
    /// does not is closed, since a late reply would confuse the next request.
    pub fn answers(&mut self, limit: std::time::Duration) -> bool {
        let Some(client) = self.client.as_ref() else {
            return false;
        };
        let replied = run(&self.runtime, &mut self.driver, async {
            match tokio::time::timeout(limit, client.batch_execute("")).await {
                Ok(reply) => reply.map(|()| true),
                Err(_) => Ok(false),
            }
        });
        if replied != Ok(true) {
            self.driver = None;
        }
        self.is_open()
    }

    // Drain even after the display limit. Later statements and errors
    // must still reach the caller, and the session remains usable.
    pub fn simple_query(
        &mut self,
        sql: &str,
        mut visit: impl FnMut(SimpleQueryMessage),
    ) -> Result<(), String> {
        let client = self.client.as_ref().ok_or_else(closed)?;
        run(&self.runtime, &mut self.driver, async {
            let mut messages = pin!(client.simple_query_raw(sql).await?);
            while let Some(message) = messages.try_next().await? {
                visit(message);
            }
            Ok(())
        })
    }

    /// The names and types of a statement's result columns. The server parses
    /// the statement without running it, and refuses more than one.
    pub fn describe(&mut self, sql: &str) -> Result<Vec<(String, Type)>, String> {
        let client = self.client.as_ref().ok_or_else(closed)?;
        run(&self.runtime, &mut self.driver, async {
            let statement = client.prepare(sql).await?;
            Ok(statement
                .columns()
                .iter()
                .map(|c| (c.name().to_owned(), c.type_().clone()))
                .collect())
        })
    }

    pub fn execute(&mut self, sql: &str, params: &[&(dyn ToSql + Sync)]) -> Result<u64, String> {
        let client = self.client.as_ref().ok_or_else(closed)?;
        run(&self.runtime, &mut self.driver, client.execute(sql, params))
    }
}

impl Drop for PgSession {
    fn drop(&mut self) {
        drop(self.client.take());
        if let Some(driver) = self.driver.take() {
            // Let the driver send Terminate after its last client is gone.
            match self.runtime.block_on(async {
                tokio::time::timeout(std::time::Duration::from_secs(2), driver).await
            }) {
                Ok(Ok(())) => {}
                Ok(Err(error)) => eprintln!("PostgreSQL disconnect failed: {error}"),
                Err(_) => eprintln!("PostgreSQL disconnect timed out."),
            }
        }
    }
}

fn closed() -> String {
    "The PostgreSQL connection is closed. Reconnect to continue.".into()
}

// PostgreSQL closes the connection after any FATAL or PANIC error, such as a
// shutdown or an idle timeout. The socket itself may report it only later.
fn ends_session(error: &Error) -> bool {
    use tokio_postgres::error::Severity;
    error.is_closed()
        || error
            .as_db_error()
            .and_then(|e| e.parsed_severity())
            .is_some_and(|s| matches!(s, Severity::Fatal | Severity::Panic))
}

fn run<T>(
    runtime: &Runtime,
    driver: &mut Option<Driver>,
    request: impl Future<Output = Result<T, Error>>,
) -> Result<T, String> {
    // A terminal connection must never be polled again, including on drop.
    let socket = driver.take().ok_or_else(closed)?;
    match runtime.block_on(select(socket, pin!(request))) {
        Either::Left((result, _)) => Err(result.err().map(pg_error).unwrap_or_else(closed)),
        Either::Right((result, socket)) => {
            if !result.as_ref().is_err_and(ends_session) {
                *driver = Some(socket);
            }
            result.map_err(pg_error)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn terminal_driver_is_never_polled_twice() {
        let runtime = Builder::new_current_thread().build().unwrap();
        let mut socket: Option<Driver> = Some(Box::pin(async { Ok(()) }));
        for _ in 0..2 {
            assert_eq!(run(&runtime, &mut socket, async { Ok(42) }), Err(closed()));
        }
    }
}
