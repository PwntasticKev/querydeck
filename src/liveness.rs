//! Finds out whether a server session still exists.
//!
//! A server restart, an idle timeout, a VPN change or a sleeping laptop can
//! end a session without telling QueryDeck. Nothing here reconnects or sends
//! a request twice. It only says whether the session is still there, so the
//! caller can report what was and was not sent.
use crate::{Database, server::Server};
use std::{sync::mpsc::channel, thread, time::Duration};

/// How long a session may take to answer an empty request.
const ANSWER: Duration = Duration::from_secs(5);

pub(crate) const NOT_SENT: &str = "The connection to the database was lost. This request was not sent, so it changed nothing. Reconnect to continue.";

/// The error for a request that was already sent when its session ended.
pub(crate) fn lost(may_write: bool, detail: &str) -> String {
    let outcome = if may_write {
        "The connection to the database was lost while this was running. It may have completed, so check the data before you run it again."
    } else {
        "The connection to the database was lost. Reconnect to continue."
    };
    format!("{outcome} Details: {detail}")
}

impl Database {
    /// False once the driver has seen the session end. Costs no round trip,
    /// so a session that ended silently still looks open.
    pub(crate) fn seems_open(&self) -> bool {
        match self {
            Self::Remote(server, _) => match server.as_ref() {
                Server::Postgres(pg) => pg.is_open(),
                Server::Mysql(_) => true,
            },
            Self::Local(_) => true,
        }
    }

    /// Gives the connection back if its session answers in time. A session
    /// that does not is dropped, which also ends its SSH tunnel.
    pub(crate) fn answering(mut self) -> Option<Self> {
        if !self.seems_open() {
            return None;
        }
        match &mut self {
            Self::Local(_) => return Some(self),
            Self::Remote(server, _) => {
                if let Server::Postgres(pg) = server.as_mut() {
                    return pg.answers(ANSWER).then_some(self);
                }
            }
        }
        // The MySQL driver has no per-request timeout, and a network that
        // drops packets can block a read for minutes. Wait on another thread
        // and leave the session to it when the time is up.
        let (tx, rx) = channel();
        thread::spawn(move || {
            let alive = match &mut self {
                Self::Remote(server, _) => match server.as_mut() {
                    Server::Mysql(my) => my.conn.ping().is_ok(),
                    Server::Postgres(_) => false,
                },
                Self::Local(_) => false,
            };
            let _ = tx.send(alive.then_some(self));
        });
        rx.recv_timeout(ANSWER).ok().flatten()
    }

    /// After a request failed: the connection, unless its session has ended.
    pub(crate) fn surviving(self) -> Option<Self> {
        match &self {
            Self::Remote(_, true) => self.answering(),
            _ => self.seems_open().then_some(self),
        }
    }
}
