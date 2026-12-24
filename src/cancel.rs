//! Out-of-band cancel for manual queries, one `Canceller` per connection.
//!
//! Safety rules:
//! - Only a manual `query` or an export can be cancelled, and only by its own
//!   IPC id.
//! - A queued query is dropped before it starts. That is safe on every engine.
//! - A running query is interrupted only on SQLite. The interrupt is issued
//!   while holding the same lock the worker needs to mark the query finished,
//!   so it can never land on a later request. If the query had already
//!   completed, SQLite clears the flag when the next statement starts on an
//!   idle connection (covered by tests).
//! - A server cancel reserves this request under the same lock. Its worker
//!   waits for delivery before any metadata lookup or subsequent command.
use crate::{Database, Grid};
use crate::{
    Server,
    remote_cancel::{Control, Delivery, INTERRUPTED, UNCERTAIN},
};
use rusqlite::InterruptHandle;
use std::sync::mpsc::{self, Receiver};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::{
    collections::HashSet,
    sync::{Mutex, MutexGuard},
};

pub const CANCELLED: &str = "Query cancelled.";
const EXPORT_UNCERTAIN: &str = "The export was cancelled and no file was changed, but the server did not confirm it. Reconnect before continuing.";
enum Engine {
    Closed,
    Sqlite(InterruptHandle),
    Remote(Box<Control>),
}

impl Engine {
    fn of(db: Option<&Database>) -> Self {
        match db {
            None => Self::Closed,
            Some(Database::Local(conn)) => Self::Sqlite(conn.get_interrupt_handle()),
            Some(Database::Remote(server, _)) => Self::Remote(Box::new(match server.as_ref() {
                Server::Postgres(pg) => pg.control.clone(),
                Server::Mysql(my) => my.control.clone(),
            })),
        }
    }
}

/// What a cancel request found.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Outcome {
    /// The running query was interrupted.
    Running,
    /// The query had not started and will not run.
    Queued,
    /// Nothing with this id is waiting or running (finished, stale or unknown).
    Idle,
}

impl Outcome {
    pub fn label(self) -> &'static str {
        match self {
            Self::Running => "running",
            Self::Queued => "queued",
            Self::Idle => "idle",
        }
    }
}

struct State {
    engine: Engine,
    delivery: Option<Receiver<Delivery>>,
    retire: bool,
    active: Option<u64>,
    queued: HashSet<u64>,
    dropped: HashSet<u64>,
    interrupted: Option<Arc<AtomicBool>>,
}

pub struct Canceller(Mutex<State>);

impl Default for Canceller {
    fn default() -> Self {
        Self(Mutex::new(State {
            engine: Engine::Closed,
            delivery: None,
            retire: false,
            active: None,
            queued: HashSet::new(),
            dropped: HashSet::new(),
            interrupted: None,
        }))
    }
}

impl Canceller {
    fn state(&self) -> MutexGuard<'_, State> {
        // Every update below is a single assignment, so a poisoned lock
        // still holds consistent state.
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Worker: call after the connection may have changed (open, sample).
    pub fn attach(&self, db: Option<&Database>) {
        self.state().engine = Engine::of(db);
    }

    /// UI thread: a manual query was handed to the worker.
    pub fn enqueue(&self, id: u64) {
        self.state().queued.insert(id);
    }

    /// Worker: the request is done, whatever happened to it.
    pub fn forget(&self, id: u64) {
        let mut state = self.state();
        state.queued.remove(&id);
        state.dropped.remove(&id);
    }

    /// Worker: run a manual query so it can be cancelled.
    pub fn guard<T>(&self, id: u64, work: impl FnOnce() -> Result<T, String>) -> Result<T, String> {
        self.guarded(id, false, work)
    }

    /// With `discard`, a cancel wins even over a result that is already
    /// complete, for work that can be thrown away without consequences.
    fn guarded<T>(
        &self,
        id: u64,
        discard: bool,
        work: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        if !self.begin(id) {
            return Err(CANCELLED.into());
        }
        let result = work();
        let (interrupted, pending) = self.finish();
        if let Some(pending) = pending {
            let delivery = pending.recv().unwrap_or(Delivery::Uncertain);
            let confirmed = result.as_ref().err().is_some_and(|e| e == INTERRUPTED);
            match delivery {
                Delivery::NotSent => {}
                Delivery::PgSent | Delivery::MyAcknowledged if confirmed => {
                    return Err(CANCELLED.into());
                }
                Delivery::MyAcknowledged => {}
                _ => {
                    self.state().retire = true;
                    return Err(format!(
                        "{UNCERTAIN} The original query may have completed."
                    ));
                }
            }
        }
        if interrupted && discard {
            return Err(CANCELLED.into());
        }
        match result {
            Err(message) if interrupted && message == "interrupted" => Err(CANCELLED.into()),
            other => other,
        }
    }

    pub fn query(&self, id: u64, db: &mut Database, sql: &str) -> crate::Result<Grid> {
        self.guard(id, || {
            self.watch(db, |db, stopped| match db {
                Database::Local(conn) => Database::sqlite_batch(conn, sql, stopped),
                Database::Remote(..) => db.query(sql),
            })
        })
    }

    /// Runs an export, which is discarded if it was cancelled at any point.
    /// Its staged file is dropped with the result.
    pub fn export<T>(
        &self,
        id: u64,
        db: &mut Database,
        work: impl FnOnce(&mut Database, &dyn Fn() -> bool) -> crate::Result<T>,
    ) -> crate::Result<T> {
        self.guarded(id, true, || self.watch(db, work))
            .map_err(|message| {
                if message.starts_with(UNCERTAIN) {
                    EXPORT_UNCERTAIN.into()
                } else {
                    message
                }
            })
    }

    // An interrupt sent before sqlite3_step or between statements can
    // be lost. Keep a request-local flag for those gaps and long VM loops.
    fn watch<T>(
        &self,
        db: &mut Database,
        work: impl FnOnce(&mut Database, &dyn Fn() -> bool) -> crate::Result<T>,
    ) -> crate::Result<T> {
        let flag = self
            .state()
            .interrupted
            .clone()
            .ok_or("Missing query state")?;
        if let Database::Local(conn) = db {
            let progress = Arc::clone(&flag);
            conn.progress_handler(1000, Some(move || progress.load(Ordering::Acquire)))
                .map_err(crate::err)?;
        }
        let result = work(db, &|| flag.load(Ordering::Acquire));
        if let Database::Local(conn) = db {
            conn.progress_handler(0, None::<fn() -> bool>)
                .map_err(crate::err)?;
        }
        result
    }

    fn begin(&self, id: u64) -> bool {
        let mut state = self.state();
        state.queued.remove(&id);
        if state.dropped.remove(&id) {
            return false;
        }
        state.active = Some(id);
        state.interrupted = Some(Arc::new(AtomicBool::new(false)));
        true
    }

    fn finish(&self) -> (bool, Option<Receiver<Delivery>>) {
        let mut state = self.state();
        state.active = None;
        let interrupted = state
            .interrupted
            .take()
            .is_some_and(|flag| flag.load(Ordering::Acquire));
        (interrupted, state.delivery.take())
    }

    /// Worker: a panic ended this request and its session is gone.
    pub fn abandon(&self, id: u64) {
        let mut state = self.state();
        state.engine = Engine::Closed;
        state.active = None;
        state.interrupted = None;
        state.delivery = None;
        state.retire = false;
        drop(state);
        self.forget(id);
    }

    pub fn retired(&self) -> bool {
        std::mem::take(&mut self.state().retire)
    }

    pub fn reserve(
        &self,
        id: u64,
    ) -> Option<impl FnOnce() -> crate::Result<Outcome> + Send + 'static> {
        let mut state = self.state();
        if state.active != Some(id) || state.delivery.is_some() {
            return None;
        }
        let Engine::Remote(control) = &state.engine else {
            return None;
        };
        let control = control.clone();
        // An export checks this between rows, so it stops writing even when
        // the server cannot be reached to interrupt it.
        if let Some(flag) = &state.interrupted {
            flag.store(true, Ordering::Release);
        }
        let (tx, rx) = mpsc::channel();
        state.delivery = Some(rx);
        Some(move || {
            let (delivery, result) = control.send();
            let _ = tx.send(delivery);
            result.map(|_| Outcome::Running)
        })
    }

    /// UI thread: never blocks on the query itself.
    pub fn cancel(&self, id: u64) -> Result<Outcome, String> {
        let mut state = self.state();
        if state.active == Some(id) {
            return match &state.engine {
                Engine::Sqlite(handle) => {
                    if let Some(flag) = &state.interrupted {
                        flag.store(true, Ordering::Release);
                    }
                    handle.interrupt();
                    Ok(Outcome::Running)
                }
                Engine::Remote(_) => {
                    Err("Cancellation is already pending or the query just started.".into())
                }
                Engine::Closed => Ok(Outcome::Idle),
            };
        }
        if state.queued.contains(&id) {
            state.dropped.insert(id);
            return Ok(Outcome::Queued);
        }
        Ok(Outcome::Idle)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::Arc, thread, time::Duration};

    const ENDLESS: &str = "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x < 5000000000) SELECT count(*) FROM n";

    fn memory() -> Database {
        Database::connect(":memory:").unwrap()
    }

    fn one(db: &mut Database) -> Result<String, String> {
        Ok(db.query("SELECT 1")?.rows[0][0].clone().unwrap())
    }

    #[test]
    fn stale_or_unknown_ids_are_idle() {
        let cancel = Canceller::default();
        let db = memory();
        cancel.attach(Some(&db));
        assert_eq!(cancel.guard(1, || Ok(1)), Ok(1));
        assert_eq!(cancel.cancel(1), Ok(Outcome::Idle));
        assert_eq!(cancel.cancel(99), Ok(Outcome::Idle));
    }

    #[test]
    fn queued_query_is_dropped_before_it_starts() {
        let cancel = Canceller::default();
        cancel.enqueue(7);
        assert_eq!(cancel.cancel(7), Ok(Outcome::Queued));
        let ran = cancel.guard(7, || Ok("ran"));
        assert_eq!(ran, Err(CANCELLED.into()));
        cancel.forget(7);
        // The id can be reused and runs normally.
        cancel.enqueue(7);
        assert_eq!(cancel.guard(7, || Ok("ran")), Ok("ran"));
    }

    #[test]
    fn unconfirmed_cancel_retires_the_session() {
        for delivery in [Delivery::PgSent, Delivery::Uncertain] {
            let cancel = Canceller::default();
            let result = cancel.guard(5, || {
                let (tx, rx) = mpsc::channel();
                cancel.state().delivery = Some(rx);
                tx.send(delivery).unwrap();
                Ok(1)
            });
            assert!(result.unwrap_err().starts_with(UNCERTAIN));
            assert!(cancel.retired());
        }
    }

    #[test]
    fn late_interrupt_does_not_reach_the_next_statement() {
        let mut db = memory();
        let handle = match &db {
            Database::Local(conn) => conn.get_interrupt_handle(),
            Database::Remote(..) => unreachable!(),
        };
        one(&mut db).unwrap();
        // The race the lock allows: the interrupt lands after the query ended.
        handle.interrupt();
        assert_eq!(one(&mut db), Ok("1".into()));
    }

    #[test]
    fn running_sqlite_query_is_interrupted_and_connection_reused() {
        let cancel = Arc::new(Canceller::default());
        let mut db = memory();
        cancel.attach(Some(&db));
        let worker = {
            let cancel = Arc::clone(&cancel);
            thread::spawn(move || {
                let result = cancel.guard(5, || db.query(ENDLESS).map(|_| ()));
                (result, one(&mut db))
            })
        };
        let outcome = (0..200)
            .map(|_| {
                thread::sleep(Duration::from_millis(10));
                cancel.cancel(5)
            })
            .find(|outcome| *outcome != Ok(Outcome::Idle));
        assert_eq!(outcome, Some(Ok(Outcome::Running)));
        let (result, next) = worker.join().unwrap();
        assert_eq!(result, Err(CANCELLED.into()));
        assert_eq!(next, Ok("1".into()));
    }
}
