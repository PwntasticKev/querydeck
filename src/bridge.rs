#[path = "cancel.rs"]
mod cancel;

use crate::{
    Database, crash,
    export::{Source, Watch},
    logins::{self, Memory, Vault},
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
        login: Option<logins::Use>,
    },
    Test {
        url: String,
        ca: Option<String>,
        #[serde(default)]
        ssh: Option<crate::ssh::Request>,
        #[serde(default, rename = "readOnly")]
        read_only: bool,
        login: Option<logins::Use>,
    },
    /// Removes the saved login of a connection the user removed.
    Forget,
    /// Saves a login entered while editing, without connecting.
    Remember {
        url: String,
        #[serde(default)]
        ssh: Option<crate::ssh::Request>,
    },
    /// Adds the connections waiting in the import file.
    Import {
        known: Vec<Value>,
    },
    /// Asks a session unused for a while whether it is still there.
    Ping,
    /// Reads an SSH server's host keys so the user can compare fingerprints.
    /// Nothing is trusted or stored here.
    SshHostKey {
        host: String,
        port: u16,
    },
    /// Exists only while running unit tests, so no build of the app or the
    /// test fixture can be asked to panic.
    #[cfg(test)]
    Panic {
        secret: String,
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
impl Action {
    /// Whether the request belongs to the connection's open session, rather
    /// than opening one or checking something else.
    fn uses_session(&self) -> bool {
        !matches!(
            self,
            Self::Open { .. }
                | Self::Sample
                | Self::Test { .. }
                | Self::SshHostKey { .. }
                | Self::Forget
                | Self::Remember { .. }
                | Self::Import { .. }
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
const CRASHED: &str = "QueryDeck hit an internal error and closed this connection. The request may have partly completed. Reconnect to continue.";
const LOST: &str = "This connection was closed by an internal error. Reconnect to continue.";
#[cfg(test)]
mod tests {
    use super::*;

    /// A worker keeps the reply channel of its first request, so one channel
    /// serves the whole test.
    struct Host {
        bridge: Bridge,
        tx: Sender<Value>,
        rx: std::sync::mpsc::Receiver<Value>,
    }
    impl Host {
        fn new() -> Self {
            let (tx, rx) = channel();
            let bridge = Bridge::default();
            Self { bridge, tx, rx }
        }
        /// Sends the requests and collects their replies by id.
        fn ask(&mut self, requests: &[Value]) -> HashMap<u64, Value> {
            for request in requests {
                let tx = self.tx.clone();
                self.bridge.dispatch(&request.to_string(), move |v| {
                    let _ = tx.send(v);
                });
            }
            let wait = std::time::Duration::from_secs(20);
            let one = |_| self.rx.recv_timeout(wait).expect("a reply to each request");
            let replies = requests.iter().map(one);
            replies.map(|v| (v["id"].as_u64().unwrap(), v)).collect()
        }
    }
    fn count(id: u64, db: &str) -> Value {
        json!({"id":id,"db":db,"op":"query","sql":"select count(*) from customers"})
    }

    #[test]
    fn a_panic_answers_every_request_and_spares_other_connections() {
        let mut host = Host::new();
        let secret = "select 'hunter2' from vault";
        let replies = host.ask(&[
            json!({"id":1,"db":"a","op":"sample"}),
            json!({"id":2,"db":"b","op":"sample"}),
            json!({"id":3,"db":"a","op":"panic","secret":secret}),
            // Already waiting behind the request that panics.
            count(4, "a"),
            json!({"id":5,"db":"a","op":"catalog"}),
            count(6, "b"),
        ]);
        let crash = &replies[&3];
        assert_eq!(crash["error"], CRASHED);
        assert_eq!(crash["retired"], true);
        let place = crash["crashed"].as_str().unwrap();
        assert!(place.starts_with("bridge.rs:"), "{place}");
        assert!(!crash.to_string().contains("hunter2"));
        for id in [4, 5] {
            assert_eq!(replies[&id]["error"], LOST);
            assert_eq!(replies[&id]["retired"], true);
            assert_eq!(replies[&id].get("crashed"), None);
        }
        assert_eq!(replies[&6]["data"]["rows"][0][0], "48");

        // Later requests fail at once, cancelling included, until it reopens.
        let replies = host.ask(&[
            count(7, "a"),
            json!({"id":8,"db":"a","op":"cancel","requestId":3}),
        ]);
        assert_eq!(replies[&7]["error"], LOST);
        assert_eq!(replies[&8]["data"]["state"], "idle");
        let replies = host.ask(&[json!({"id":9,"db":"a","op":"sample"}), count(10, "a")]);
        assert_eq!(replies[&9].get("error"), None);
        assert_eq!(replies[&10]["data"]["rows"][0][0], "48");
        // Nothing keeps the connection busy, so it can also be closed.
        let replies = host.ask(&[json!({"id":11,"db":"a","op":"close"})]);
        assert_eq!(replies[&11].get("error"), None);
    }

    #[test]
    fn a_panic_during_an_export_is_answered_once_and_leaves_no_file() {
        let folder =
            std::env::temp_dir().join(format!("querydeck-export-panic-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&folder);
        std::fs::create_dir_all(&folder).unwrap();
        let path = folder.join("out.csv");
        std::fs::write(&path, "previous").unwrap();
        let entries = || std::fs::read_dir(&folder).unwrap().count();
        let mut bridge = Bridge::default();
        let (tx, rx) = channel::<Value>();
        // Rows are being written when the first progress reply panics.
        bridge.dispatch(
            &json!({"id":1,"db":"a","op":"sample"}).to_string(),
            move |v| {
                let progress = v.get("progress").is_some();
                tx.send(v).unwrap();
                assert!(!progress, "secret row value");
            },
        );
        let endless = "select a.id from orders a, orders b, orders c, orders d";
        let export = |id: u64, sql: &str| {
            json!({"id":id,"db":"a","op":"exportquery","sql":sql,"format":"csv"}).to_string()
        };
        bridge.dispatch_with_destination(&export(2, endless), Some(path.clone()), |_| {});
        // Both wait behind the export that fails.
        bridge.dispatch_with_destination(&export(3, "select 1"), Some(path.clone()), |_| {});
        bridge.dispatch(&count(4, "a").to_string(), |_| {});
        let next = || {
            rx.recv_timeout(Duration::from_secs(20))
                .expect("a reply to each request")
        };
        assert_eq!(next()["id"], 1);
        assert!(next()["progress"]["rows"].as_u64().is_some());
        let crash = next();
        assert_eq!(crash["id"], 2);
        assert_eq!(crash["error"], CRASHED);
        assert_eq!(crash["retired"], true);
        assert!(crash["crashed"].is_string());
        assert!(!crash.to_string().contains("secret"));
        for id in [3, 4] {
            let reply = next();
            assert_eq!(reply["id"], id);
            assert_eq!(reply["error"], LOST);
            assert_eq!(reply.get("crashed"), None);
        }
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "previous");
        assert_eq!(entries(), 1);
        // The next session can export again.
        bridge.dispatch(&json!({"id":5,"db":"a","op":"sample"}).to_string(), |_| {});
        assert_eq!(next().get("error"), None);
        bridge.dispatch_with_destination(&export(6, "select 1"), Some(path.clone()), |_| {});
        assert_eq!(next()["data"]["rows"], 1);
        assert_eq!(entries(), 1);
        assert!(rx.try_recv().is_err(), "every request is answered once");
        std::fs::remove_dir_all(&folder).unwrap();
    }

    #[test]
    fn a_connection_whose_thread_is_gone_can_be_reopened() {
        let mut host = Host::new();
        let dead = || Worker {
            lease: Arc::new(()),
            queue: channel().0,
            cancel: Arc::default(),
        };
        host.bridge.workers.insert("a".into(), dead());
        host.bridge.workers.insert("b".into(), dead());
        let replies = host.ask(&[count(1, "a")]);
        assert_eq!(replies[&1]["error"], LOST);
        assert_eq!(replies[&1]["retired"], true);
        assert_eq!(replies[&1]["crashed"], "");
        let sample = json!({"id":2,"db":"b","op":"sample"});
        let replies = host.ask(&[sample, count(3, "b")]);
        assert_eq!(replies[&3]["data"]["rows"][0][0], "48");
    }

    #[test]
    fn logins_are_saved_and_forgotten_without_a_session() {
        let vault = Arc::new(Memory::default());
        let mut host = Host::new();
        host.bridge = Bridge::default().saving_in(vault.clone());
        let url = "postgresql://demo:hunter2@db.invalid:5432/orders";
        let replies = host.ask(&[json!({"id":1,"db":"a","op":"remember","url":url})]);
        assert_eq!(replies[&1]["data"]["saved"], true);
        assert!(!replies[&1].to_string().contains("hunter2"));
        assert!(vault.read("a").unwrap().is_some());
        // A blank password keeps the saved one.
        let blank = "postgresql://demo:@db.invalid:5432/billing";
        let replies = host.ask(&[json!({"id":2,"db":"a","op":"remember","url":blank})]);
        assert_eq!(replies[&2]["data"]["saved"], true);
        assert!(vault.read("a").unwrap().unwrap().contains("hunter2"));
        host.ask(&[json!({"id":3,"db":"a","op":"forget"})]);
        assert_eq!(vault.read("a").unwrap(), None);
        assert!(host.bridge.workers.is_empty());
    }

    #[test]
    fn a_failed_connection_saves_nothing() {
        let vault = Arc::new(Memory::default());
        let mut host = Host::new();
        host.bridge = Bridge::default().saving_in(vault.clone());
        // Port 1 on loopback refuses.
        let url = "postgresql://demo:hunter2@127.0.0.1:1/orders?sslmode=disable";
        let replies = host
            .ask(&[json!({"id":1,"db":"a","op":"open","url":url,"login":{"id":"a","save":true}})]);
        assert!(replies[&1]["error"].is_string());
        assert_eq!(vault.read("a").unwrap(), None);
    }

    #[test]
    fn a_ping_answers_only_for_an_open_session() {
        let mut host = Host::new();
        let replies = host.ask(&[
            json!({"id":1,"db":"a","op":"ping"}),
            json!({"id":2,"db":"a","op":"sample"}),
            json!({"id":3,"db":"a","op":"ping"}),
        ]);
        assert_eq!(replies[&1]["error"], "Open this connection first.");
        assert_eq!(replies[&3].get("error"), None);
    }

    #[test]
    fn failed_requests_report_how_long_they_took() {
        let mut host = Host::new();
        let replies = host.ask(&[json!({"id":1,"db":"a","op":"catalog"})]);
        assert_eq!(replies[&1]["error"], "Open this connection first.");
        assert!(replies[&1]["ms"].as_f64().is_some());
    }

    #[test]
    fn test_is_isolated_from_open_session_and_does_not_create_files() {
        let mut slot = Some(sample().unwrap());
        let test = |url: String| Action::Test {
            url,
            ca: None,
            ssh: None,
            read_only: false,
            login: None,
        };
        let free = Canceller::default();
        let vault = Memory::default();
        let handle =
            |slot: &mut Option<Database>, action| handle(slot, action, &vault, &free, 0, &|_| {});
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
fn open(
    url: &str,
    existing: bool,
    ca: Option<&str>,
    ssh: Option<crate::ssh::Request>,
    read_only: bool,
    login: Option<logins::Use>,
    vault: &dyn Vault,
) -> Result<(Database, Value), String> {
    let Some(login) = login else {
        let db = Database::open(url, existing, ca, ssh, read_only)?;
        return Ok((db, Value::Null));
    };
    let (url, ssh) = logins::fill(vault, &login.id, url, ssh)?;
    let db = Database::open(&url, existing, ca, ssh.clone(), read_only)?;
    // The connection is open either way, so a store that refuses is only
    // worth a note.
    let saved = match login.save {
        Some(true) => logins::save(vault, &login.id, &url, ssh.as_ref()),
        Some(false) => vault.delete(&login.id).map(|()| false),
        None => return Ok((db, Value::Null)),
    };
    let outcome = match saved {
        Ok(saved) => json!({ "saved": saved }),
        Err(error) => json!({"saved": false, "unsaved": error}),
    };
    Ok((db, outcome))
}
fn handle(
    slot: &mut Option<Database>,
    action: Action,
    vault: &dyn Vault,
    cancel: &Canceller,
    id: u64,
    progress: &dyn Fn(u64),
) -> Reply {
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
            login,
        } => {
            let (url, ssh) = match login {
                Some(login) => logins::fill(vault, &login.id, &url, ssh)?,
                None => (url, ssh),
            };
            return test_connection(&url, ca.as_deref(), ssh, read_only);
        }
        Action::Open {
            url,
            existing,
            ca,
            ssh,
            read_only,
            login,
        } => {
            let ca = ca.as_deref();
            let (db, outcome) = open(&url, existing, ca, ssh, read_only, login, vault)?;
            *slot = Some(db);
            return Ok(outcome);
        }
        Action::SshHostKey { host, port } => {
            let programs = crate::ssh::Programs::system();
            let keys = crate::ssh::scan_host_keys(&programs, host.trim(), port)?;
            return Ok(json!({ "keys": keys }));
        }
        #[cfg(test)]
        Action::Panic { secret } => panic!("internal state: {secret}"),
        _ => slot.as_mut().ok_or("Open this connection first.")?,
    };
    match &action {
        Action::Query { sql, .. } | Action::ExportQuery { sql, .. } => db.guard_script(sql)?,
        Action::Edit { .. }
        | Action::PreviewRow { .. }
        | Action::ApplyRow { .. }
        | Action::PreviewColumn { .. }
        | Action::ApplyColumn { .. } => db.refuse_change()?,
        _ => {}
    }
    Ok(match action {
        // Asking happened on the way here, see `on_session`.
        Action::Ping => Value::Null,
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
        Err(error) => {
            json!({"id":id,"error":error,"ms":start.elapsed().as_secs_f64()*1000.})
        }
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
    vault: &dyn Vault,
    cancel: &Canceller,
    id: u64,
    idle: bool,
    progress: &dyn Fn(u64),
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
    match handle(slot, action, vault, cancel, id, progress) {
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
    vault: &dyn Vault,
    cancel: &Canceller,
    idle_check: Duration,
    reply: impl Fn(Value),
) {
    let mut slot = None;
    // Set by a panic until another session opens. Independent of `gone`: a
    // crash is QueryDeck's own failure, a loss is the server's or network's.
    let mut crashed = false;
    // Set from the loss of a session until another one opens, so requests
    // that were waiting behind the failed one say what happened too.
    let mut gone = false;
    // Wall time, because some monotonic clocks stop while a laptop sleeps.
    let mut used = SystemTime::now();
    for request in std::iter::once(first).chain(rest) {
        let start = Instant::now();
        let id = request.id;
        if crashed && request.action.uses_session() {
            cancel.forget(id);
            drop(request.lease);
            reply(json!({"id":id,"error":LOST,"retired":true}));
            continue;
        }
        let answer = crash::contain(|| {
            let reopens = matches!(request.action, Action::Open { .. } | Action::Sample);
            let progress = |rows: u64| reply(json!({"id":id,"progress":{"rows":rows}}));
            let (result, loss) = if !request.action.uses_session() {
                let result = handle(&mut slot, request.action, vault, cancel, id, &progress);
                (result, None)
            } else if gone {
                let error = Err(crate::liveness::NOT_SENT.into());
                (error, Some(Loss { sent: false }))
            } else {
                let idle = used.elapsed().map_or(true, |time| time >= idle_check);
                on_session(
                    &mut slot,
                    request.action,
                    vault,
                    cancel,
                    id,
                    idle,
                    &progress,
                )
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
            // A lost session needs no retiring, and is reported only as lost.
            if let Some(Loss { sent }) = loss {
                response["lost"] = json!({"sent":sent});
            } else if retired {
                response["retired"] = json!(true);
            }
            response
        });
        match answer {
            Ok(response) => {
                crashed &= slot.is_none();
                reply(response)
            }
            Err(place) => {
                // Nothing the panic interrupted can be trusted, so end the
                // session. Closing it can panic as well.
                let _ = crash::contain(|| drop(slot.take()));
                cancel.abandon(id);
                crashed = true;
                gone = false;
                reply(json!({"id":id,"error":CRASHED,"retired":true,"crashed":place}))
            }
        }
    }
}
/// A session unused for this long is asked for a reply before the next
/// request. Shorter pauses skip the extra round trip.
const IDLE_CHECK: Duration = Duration::from_secs(30);
pub struct Bridge {
    workers: HashMap<String, Worker>,
    idle_check: Duration,
    vault: Arc<dyn Vault>,
    import: Option<PathBuf>,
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
            vault: Arc::new(Memory::default()),
            import: None,
        }
    }

    /// Where passwords are saved. Until the app names a store they last
    /// only as long as this bridge, so tests never touch the real one.
    pub fn saving_in(self, vault: Arc<dyn Vault>) -> Self {
        Self { vault, ..self }
    }

    /// The file whose connections `import` adds.
    pub fn importing(self, import: Option<PathBuf>) -> Self {
        Self { import, ..self }
    }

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
        // Neither belongs to a connection's queue, and the store can wait on
        // the user, so they get a thread of their own.
        if matches!(
            req.action,
            Action::Forget | Action::Remember { .. } | Action::Import { .. }
        ) {
            let (vault, import) = (Arc::clone(&self.vault), self.import.clone());
            thread::spawn(move || {
                let start = Instant::now();
                let result = crash::contain(|| match req.action {
                    Action::Import { known } => match import {
                        Some(path) => crate::import::take(&path, &known, &*vault).map(Value::from),
                        None => Ok(json!([])),
                    },
                    Action::Remember { url, ssh } => {
                        // Whatever was left blank keeps its saved value.
                        let (url, ssh) = logins::fill(&*vault, &req.db, &url, ssh)?;
                        let saved = logins::save(&*vault, &req.db, &url, ssh.as_ref())?;
                        Ok(json!({ "saved": saved }))
                    }
                    _ => vault.delete(&req.db).map(|()| Value::Null),
                });
                let failed = |_| Err("QueryDeck could not finish this request.".into());
                reply(finish(req.id, start, result.unwrap_or_else(failed)))
            });
            return;
        }
        if let Action::Cancel { request_id } = req.action {
            let worker = self.workers.get(&req.db);
            if let Some(send) = worker.and_then(|w| w.cancel.reserve(request_id)) {
                thread::spawn(move || {
                    reply(match crash::contain(send) {
                        Ok(Ok(outcome)) => json!({"id":req.id,"data":{"state":outcome.label()}}),
                        Ok(Err(error)) => json!({"id":req.id,"error":error}),
                        Err(_) => json!({"id":req.id,"error":"The cancel request failed."}),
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
            let Err(unsent) = worker.queue.send(req) else {
                return;
            };
            // The worker's thread is gone. Only a new session can replace it.
            self.workers.remove(&unsent.0.db);
            if unsent.0.action.uses_session() {
                // Where it stopped is unknown, but the page still has to hear.
                reply(json!({"id":id,"error":LOST,"retired":true,"crashed":""}));
                return;
            }
            req = unsent.0;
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
        let vault = Arc::clone(&self.vault);
        thread::spawn(move || serve(req, rx.into_iter(), &*vault, &cancel, idle_check, reply));
    }
}
