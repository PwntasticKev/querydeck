#[path = "cancel.rs"]
mod cancel;

use crate::{
    Database,
    export::{Source, Watch},
};
use cancel::{CANCELLED, Canceller};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Arc,
        mpsc::{Sender, channel},
    },
    thread,
    time::Instant,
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
    },
    Test {
        url: String,
        ca: Option<String>,
        #[serde(default)]
        ssh: Option<crate::ssh::Request>,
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
    /// Streams a whole table into a file. Both exports send replies with only
    /// `progress` while they run, and can be cancelled like a query.
    ExportTable {
        table: String,
        target: String,
        browse: Option<crate::browse::Browse>,
        #[serde(default)]
        format: crate::ExportFormat,
        #[serde(skip)]
        destination: Option<PathBuf>,
    },
    /// Runs one SELECT again and streams every row into a file.
    ExportQuery {
        sql: String,
        source: Option<String>,
        #[serde(default)]
        format: crate::ExportFormat,
        #[serde(skip)]
        destination: Option<PathBuf>,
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
        };
        let free = Canceller::default();
        let handle = |slot: &mut Option<Database>, action| handle(slot, action, &free, 0, &|_| {});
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
fn test_connection(url: &str, ca: Option<&str>, ssh: Option<crate::ssh::Request>) -> Reply {
    let path = std::path::Path::new(url);
    if path.is_absolute() && !path.exists() {
        return Err("Choose an existing SQLite file to test. Connect creates a new file.".into());
    }
    // Never swap out the user's live session or create a database on a test.
    let mut probe = Database::open(url, true, ca, ssh)?;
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
fn export(
    db: &mut Database,
    source: Source,
    format: crate::ExportFormat,
    destination: Option<PathBuf>,
    cancel: &Canceller,
    id: u64,
    progress: &dyn Fn(u64),
) -> Reply {
    let path = destination.ok_or("Choose a destination first.")?;
    let staged = cancel.export(id, db, |db, stopped| {
        db.export(&source, format, &path, &Watch { progress, stopped })
    })?;
    Ok(json!({"rows": staged.commit()?}))
}
fn handle(
    slot: &mut Option<Database>,
    action: Action,
    cancel: &Canceller,
    id: u64,
    progress: &dyn Fn(u64),
) -> Reply {
    let db = match action {
        Action::Sample => {
            *slot = Some(sample()?);
            return Ok(Value::Null);
        }
        Action::Test { url, ca, ssh } => return test_connection(&url, ca.as_deref(), ssh),
        Action::Open {
            url,
            existing,
            ca,
            ssh,
        } => {
            *slot = Some(Database::open(&url, existing, ca.as_deref(), ssh)?);
            return Ok(Value::Null);
        }
        Action::SshHostKey { host, port } => {
            let programs = crate::ssh::Programs::system();
            let keys = crate::ssh::scan_host_keys(&programs, host.trim(), port)?;
            return Ok(json!({ "keys": keys }));
        }
        _ => slot.as_mut().ok_or("Open this connection first.")?,
    };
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
            format,
            destination,
        } => {
            let source = Source::Table {
                table,
                target,
                browse,
            };
            export(db, source, format, destination, cancel, id, progress)?
        }
        Action::ExportQuery {
            sql,
            source,
            format,
            destination,
        } => {
            let source = Source::Query { sql, source };
            export(db, source, format, destination, cancel, id, progress)?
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
fn serve(
    first: Request,
    rest: impl Iterator<Item = Request>,
    cancel: &Canceller,
    reply: impl Fn(Value),
) {
    let mut slot = None;
    for request in std::iter::once(first).chain(rest) {
        let start = Instant::now();
        let id = request.id;
        let reopens = matches!(request.action, Action::Open { .. } | Action::Sample);
        let progress = |rows: u64| reply(json!({"id":id,"progress":{"rows":rows}}));
        let result = handle(&mut slot, request.action, cancel, id, &progress);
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
        reply(response)
    }
}
#[derive(Default)]
pub struct Bridge {
    workers: HashMap<String, Worker>,
}
impl Bridge {
    pub fn dispatch(&mut self, raw: &str, reply: impl Fn(Value) + Send + 'static) {
        self.dispatch_with_destination(raw, None, reply)
    }

    // File paths can only come from the host's save dialog, never from JSON.
    pub fn dispatch_with_destination(
        &mut self,
        raw: &str,
        path: Option<PathBuf>,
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
        if let Action::ExportTable { destination, .. } | Action::ExportQuery { destination, .. } =
            &mut req.action
        {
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
        let manual = matches!(
            req.action,
            Action::Query { .. } | Action::ExportTable { .. } | Action::ExportQuery { .. }
        );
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
        thread::spawn(move || serve(req, rx.into_iter(), &cancel, reply));
    }
}
