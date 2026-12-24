#[path = "cancel.rs"]
mod cancel;

use crate::Database;
use cancel::{CANCELLED, Canceller};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{
        Arc,
        mpsc::{Sender, channel},
    },
    thread,
    time::{Duration, Instant, SystemTime},
};

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
enum Action {
    Open {
        url: String,
        #[serde(default)]
        existing: bool,
        ca: Option<String>,
        #[serde(default)]
        ssh: Option<crate::ssh::Request>,
        #[serde(default, rename = "readOnly")]
        read_only: bool,
    },
    Test {
        url: String,
        ca: Option<String>,
        #[serde(default)]
        ssh: Option<crate::ssh::Request>,
        #[serde(default, rename = "readOnly")]
        read_only: bool,
    },
    /// Reads an SSH server's host keys so the user can compare fingerprints.
    /// Nothing is trusted or stored here.
    SshHostKey {
        host: String,
        port: u16,
    },
    Close,
    /// Out of band: never waits behind the connection's queue.
    Cancel {
        #[serde(rename = "requestId")]
        request_id: u64,
    },
    Sample,
    Catalog,
    Transaction,
    Schemas,
    UseSchema {
        name: String,
    },
    EndTransaction {
        commit: bool,
    },
    Scope,
    Columns {
        table: String,
    },
    TableScript {
        table: String,
    },
    RelationTarget {
        table: String,
        view: bool,
    },
    Details {
        table: String,
    },
    Page {
        table: String,
        offset: u32,
        // Kept untyped so a malformed cursor falls back to OFFSET paging
        // instead of failing the whole request.
        #[serde(default)]
        after: Option<Value>,
        browse: Option<crate::browse::Browse>,
    },
    ExportTable {
        table: String,
        target: String,
        browse: Option<crate::browse::Browse>,
        #[serde(skip)]
        destination: Option<std::path::PathBuf>,
    },
    PreviewRow {
        table: String,
        change: crate::row::RowChange,
    },
    ApplyRow {
        table: String,
        change: crate::row::RowChange,
        preview: crate::row::Preview,
    },
    PreviewColumn {
        table: String,
        change: crate::schema::ColumnChange,
    },
    ApplyColumn {
        table: String,
        change: crate::schema::ColumnChange,
        preview: crate::schema::Preview,
    },
    Query {
        sql: String,
        source: Option<String>,
    },
    Edit {
        table: String,
        keys: Vec<(String, String)>,
        column: String,
        old: Option<String>,
        value: Option<String>,
        target: Option<String>,
    },
}
impl Action {
    /// Whether the request belongs to the connection's open session, rather
    /// than opening one or checking something else.
    fn uses_session(&self) -> bool {
        !matches!(
            self,
            Self::Open { .. } | Self::Sample | Self::Test { .. } | Self::SshHostKey { .. }
        )
    }

    /// Whether running it could have changed something, so losing the reply
    /// leaves the outcome unknown.
    fn may_write(&self) -> bool {
        matches!(
            self,
            Self::Query { .. }
                | Self::Edit { .. }
                | Self::ApplyRow { .. }
                | Self::ApplyColumn { .. }
                | Self::EndTransaction { .. }
        )
    }
}
#[derive(Deserialize)]
struct Request {
    id: u64,
    db: String,
    #[serde(skip)]
    lease: Option<Arc<()>>,
    #[serde(flatten)]
    action: Action,
}
type Reply = Result<Value, String>;
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_is_isolated_from_open_session_and_does_not_create_files() {
        let mut slot = Some(sample().unwrap());
        let test = |url: String| Action::Test {
            url,
            ca: None,
            ssh: None,
            read_only: false,
        };
        let free = Canceller::default();
        let handle = |slot: &mut Option<Database>, action| handle(slot, action, &free, 0);
        let result = handle(&mut slot, test(":memory:".into())).unwrap();
        assert_eq!(result["version"], rusqlite::version());
        let missing = std::env::temp_dir().join(format!("strata-probe-{}.db", std::process::id()));
        assert!(!missing.exists());
        assert!(handle(&mut slot, test(missing.display().to_string())).is_err());
        assert!(!missing.exists());
        let grid = slot
            .as_mut()
            .unwrap()
            .query("select count(*) from customers")
            .unwrap();
        assert_eq!(grid.rows[0][0].as_deref(), Some("48"));
    }
}
fn sample() -> Result<Database, String> {
    let mut db = Database::connect(":memory:")?;
    if let Database::Local(c) = &mut db {
        c.execute_batch(include_str!("sample.sql"))
            .map_err(|e| e.to_string())?
    }
    Ok(db)
}
fn test_connection(
    url: &str,
    ca: Option<&str>,
    ssh: Option<crate::ssh::Request>,
    read_only: bool,
) -> Reply {
    let path = std::path::Path::new(url);
    if path.is_absolute() && !path.exists() {
        return Err("Choose an existing SQLite file to test. Connect creates a new file.".into());
    }
    // Never swap out the user's live session or create a database on a test.
    let mut probe = Database::open(url, true, ca, ssh, read_only)?;
    let sql = match &probe {
        Database::Local(_) => "SELECT sqlite_version()",
        Database::Remote(_, _) => "SELECT version()",
    };
    let grid = probe.query(sql)?;
    let version = grid
        .rows
        .first()
        .and_then(|row| row.first())
        .and_then(Option::as_deref)
        .ok_or("The database did not report a version.")?;
    probe.catalog()?;
    Ok(json!({"version":version}))
}
fn handle(slot: &mut Option<Database>, action: Action, cancel: &Canceller, id: u64) -> Reply {
    let db = match action {
        Action::Sample => {
            *slot = Some(sample()?);
            return Ok(Value::Null);
        }
        Action::Test {
            url,
            ca,
            ssh,
            read_only,
        } => return test_connection(&url, ca.as_deref(), ssh, read_only),
        Action::Open {
            url,
            existing,
            ca,
            ssh,
            read_only,
        } => {
            *slot = Some(Database::open(
                &url,
                existing,
                ca.as_deref(),
                ssh,
                read_only,
            )?);
            return Ok(Value::Null);
        }
        Action::SshHostKey { host, port } => {
            let programs = crate::ssh::Programs::system();
            let keys = crate::ssh::scan_host_keys(&programs, host.trim(), port)?;
            return Ok(json!({ "keys": keys }));
        }
        _ => slot.as_mut().ok_or("Open this connection first.")?,
    };
    match &action {
        Action::Query { sql, .. } => db.guard_script(sql)?,
        Action::Edit { .. }
        | Action::PreviewRow { .. }
        | Action::ApplyRow { .. }
        | Action::PreviewColumn { .. }
        | Action::ApplyColumn { .. } => db.refuse_change()?,
        _ => {}
    }
    Ok(match action {
        Action::Scope => json!(db.scope()?),
        Action::Catalog => db.catalog()?.into_json(),
        Action::Transaction => json!({"state": db.transaction()?}),
        Action::Schemas => json!(db.schemas()?),
        Action::UseSchema { name } => json!({"scope": db.use_schema(&name)?}),
        Action::EndTransaction { commit } => json!({"state": db.end_transaction(commit)?}),
        Action::Columns { table } => db.columns(&table)?.into_json(),
        Action::RelationTarget { table, view } => {
            let (target, fields) = db.page_source(&table)?;
            if !view {
                db.verify_mysql_base(&target)?;
            }
            if fields.rows.is_empty() || fields.truncated {
                return Err("Refresh the table list and try again.".into());
            }
            json!({"target":target,"fields":fields.rows})
        }
        Action::TableScript { table } => json!({"sql": db.table_script(&table)?}),
        Action::Details { table } => json!(db.details(&table)?),
        Action::Page {
            table,
            offset,
            after,
            browse,
        } => {
            let cursor = crate::paging::Cursor::from_json(after.as_ref());
            db.page(&table, offset, cursor.as_ref(), browse.as_ref())?
                .into_json()
        }
        Action::ExportTable {
            table,
            target,
            browse,
            destination,
        } => {
            let path = destination.ok_or("Choose a CSV destination first.")?;
            json!({"rows":db.export_csv(&table,&target,browse.as_ref(),&path)?})
        }
        Action::PreviewRow { table, change } => json!(db.preview_row(&table, &change)?),
        Action::ApplyRow {
            table,
            change,
            preview,
        } => {
            db.apply_row(&table, &change, &preview)?;
            Value::Null
        }
        Action::PreviewColumn { table, change } => json!(db.preview_column(&table, &change)?),
        Action::ApplyColumn {
            table,
            change,
            preview,
        } => {
            db.apply_column(&table, &change, &preview)?;
            Value::Null
        }
        Action::Query { sql, source } => {
            let grid = cancel.query(id, db, &sql)?;
            if let Some(table) = source {
                match db.result_source(&table, &grid.columns) {
                    Ok((target, fields)) => {
                        let page = crate::Page {
                            grid,
                            fields: fields.rows,
                            target,
                        };
                        return Ok(page.into_json());
                    }
                    Err(reason) => {
                        let mut result = grid.into_json();
                        result["readOnlyReason"] = json!(reason);
                        return Ok(result);
                    }
                }
            }
            grid.into_json()
        }
        Action::Edit {
            table,
            keys,
            column,
            old,
            value,
            target,
        } => {
            db.edit_target(&table, keys, &column, old, value, target.as_deref())?;
            Value::Null
        }
        _ => return Err("Unsupported request.".into()),
    })
}
struct Worker {
    lease: Arc<()>,
    queue: Sender<Request>,
    cancel: Arc<Canceller>,
}
fn cancel_reply(worker: Option<&Worker>, id: u64, target: u64) -> Value {
    let outcome = worker.map_or(Ok(cancel::Outcome::Idle), |w| w.cancel.cancel(target));
    match outcome {
        Ok(outcome) => json!({"id":id,"data":{"state":outcome.label()}}),
        Err(error) => json!({"id":id,"error":error}),
    }
}
fn finish(id: u64, start: Instant, result: Reply) -> Value {
    match result {
        Ok(data) => {
            // json! would serialize the entire grid a second time.
            let mut reply = json!({"id":id,"ms":start.elapsed().as_secs_f64()*1000.});
            reply["data"] = data;
            reply
        }
        Err(error) if error == CANCELLED => json!({"id":id,"error":error,"cancelled":true}),
        Err(error) => json!({"id":id,"error":error}),
    }
}
/// Why a request failed when its session is gone, and whether it was sent.
struct Loss {
    sent: bool,
}
/// Runs one request on the open session. A session that ended is dropped and
/// reported, never replaced, and the request is never sent again.
fn on_session(
    slot: &mut Option<Database>,
    action: Action,
    cancel: &Canceller,
    id: u64,
    idle: bool,
) -> (Reply, Option<Loss>) {
    let open = slot.is_some();
    // Sleep and network changes happen while nothing runs. Asking first means
    // the user's SQL is not sent into a connection that may not reply.
    if idle {
        *slot = slot.take().and_then(Database::answering);
    } else {
        *slot = slot.take().filter(Database::seems_open);
    }
    if open && slot.is_none() {
        let error = Err(crate::liveness::NOT_SENT.into());
        return (error, Some(Loss { sent: false }));
    }
    let may_write = action.may_write();
    match handle(slot, action, cancel, id) {
        Err(detail) if open && detail != CANCELLED => {
            *slot = slot.take().and_then(Database::surviving);
            if slot.is_some() {
                return (Err(detail), None);
            }
            let error = crate::liveness::lost(may_write, &detail);
            (Err(error), Some(Loss { sent: true }))
        }
        result => (result, None),
    }
}
fn serve(
    first: Request,
    rest: impl Iterator<Item = Request>,
    cancel: &Canceller,
    idle_check: Duration,
    reply: impl Fn(Value),
) {
    let mut slot = None;
    // Set from the loss of a session until another one opens, so requests
    // that were waiting behind the failed one say what happened too.
    let mut gone = false;
    // Wall time, because some monotonic clocks stop while a laptop sleeps.
    let mut used = SystemTime::now();
    for request in std::iter::once(first).chain(rest) {
        let start = Instant::now();
        let id = request.id;
        let reopens = matches!(request.action, Action::Open { .. } | Action::Sample);
        let (result, loss) = if !request.action.uses_session() {
            (handle(&mut slot, request.action, cancel, id), None)
        } else if gone {
            let error = Err(crate::liveness::NOT_SENT.into());
            (error, Some(Loss { sent: false }))
        } else {
            let idle = used.elapsed().map_or(true, |time| time >= idle_check);
            on_session(&mut slot, request.action, cancel, id, idle)
        };
        used = SystemTime::now();
        gone = slot.is_none() && (gone || loss.is_some());
        if loss.is_some() {
            cancel.attach(None);
        }
        let retired = cancel.retired();
        if retired {
            slot = None;
            cancel.attach(None);
        }
        if reopens {
            cancel.attach(slot.as_ref());
        }
        cancel.forget(id);
        drop(request.lease);
        let mut response = finish(id, start, result);
        if retired {
            response["retired"] = json!(true);
        }
        if let Some(Loss { sent }) = loss {
            response["lost"] = json!({"sent":sent});
        }
        reply(response)
    }
}
/// A session unused for this long is asked for a reply before the next
/// request. Shorter pauses skip the extra round trip.
const IDLE_CHECK: Duration = Duration::from_secs(30);
pub struct Bridge {
    workers: HashMap<String, Worker>,
    idle_check: Duration,
}
impl Default for Bridge {
    fn default() -> Self {
        Self::checking_after(IDLE_CHECK)
    }
}
impl Bridge {
    /// Tests use a short pause to stand in for a laptop that slept.
    pub fn checking_after(idle_check: Duration) -> Self {
        Self {
            workers: HashMap::new(),
            idle_check,
        }
    }

    pub fn dispatch(&mut self, raw: &str, reply: impl Fn(Value) + Send + 'static) {
        self.dispatch_with_destination(raw, None, reply)
    }

    // File paths can only come from the host's save dialog, never from JSON.
    pub fn dispatch_with_destination(
        &mut self,
        raw: &str,
        path: Option<std::path::PathBuf>,
        reply: impl Fn(Value) + Send + 'static,
    ) {
        let mut req: Request = match serde_json::from_str(raw) {
            Ok(req) => req,
            Err(e) => {
                let id = serde_json::from_str::<Value>(raw)
                    .ok()
                    .and_then(|v| v["id"].as_u64());
                reply(json!({"id":id,"error":e.to_string()}));
                return;
            }
        };
        if let Action::ExportTable { destination, .. } = &mut req.action {
            *destination = path;
        }
        if let Action::Cancel { request_id } = req.action {
            let worker = self.workers.get(&req.db);
            if let Some(send) = worker.and_then(|w| w.cancel.reserve(request_id)) {
                thread::spawn(move || {
                    reply(match send() {
                        Ok(outcome) => json!({"id":req.id,"data":{"state":outcome.label()}}),
                        Err(error) => json!({"id":req.id,"error":error}),
                    })
                });
            } else {
                reply(cancel_reply(worker, req.id, request_id));
            }
            return;
        }
        if matches!(req.action, Action::Close) {
            if self
                .workers
                .get(&req.db)
                .is_some_and(|w| Arc::strong_count(&w.lease) > 1)
            {
                reply(
                    json!({"id":req.id,"error":"Wait for pending requests before disconnecting."}),
                );
                return;
            }
            self.workers.remove(&req.db);
            reply(json!({"id":req.id}));
            return;
        }
        let id = req.id;
        let manual = matches!(req.action, Action::Query { .. });
        if let Some(worker) = self.workers.get(&req.db) {
            req.lease = Some(worker.lease.clone());
            if manual {
                worker.cancel.enqueue(id);
            }
            if worker.queue.send(req).is_err() {
                worker.cancel.forget(id);
                reply(json!({"id":id,"error":"Connection lost. Reconnect to continue."}))
            }
            return;
        }
        let (queue, rx) = channel::<Request>();
        let cancel = Arc::new(Canceller::default());
        if manual {
            cancel.enqueue(id);
        }
        // A queued or running command holds a lease until its reply is ready.
        let lease = Arc::new(());
        req.lease = Some(lease.clone());
        let worker = Worker {
            lease,
            queue,
            cancel: Arc::clone(&cancel),
        };
        self.workers.insert(req.db.clone(), worker);
        let idle_check = self.idle_check;
        thread::spawn(move || serve(req, rx.into_iter(), &cancel, idle_check, reply));
    }
}
