//! Exports through the IPC bridge, SQLite only (no servers).
use querydeck::bridge::Bridge;
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::mpsc::{Receiver, Sender, channel},
    time::Duration,
};

// Far more rows than can be written while the test runs.
const ENDLESS: &str = "select a.id from n a, n b, n c, n d";
const WAIT: Duration = Duration::from_secs(20);

struct Folder(PathBuf);

impl Folder {
    fn new(label: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "querydeck-export-ipc-{}-{label}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }

    fn entries(&self) -> Vec<String> {
        let mut names = fs::read_dir(&self.0)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        names.sort();
        names
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// A connection worker answers every request through the first one's reply
/// function, so replies are sorted by id here.
struct Replies {
    tx: Sender<Value>,
    rx: Receiver<Value>,
    early: Vec<Value>,
}

impl Replies {
    fn new() -> Self {
        let (tx, rx) = channel();
        Self {
            tx,
            rx,
            early: Vec::new(),
        }
    }

    fn next(&mut self, id: u64) -> Value {
        if let Some(i) = self.early.iter().position(|v| v["id"] == id) {
            return self.early.remove(i);
        }
        loop {
            let reply = self.rx.recv_timeout(WAIT).expect("no reply");
            if reply["id"] == id {
                return reply;
            }
            self.early.push(reply);
        }
    }

    /// The final reply, after any progress.
    fn settle(&mut self, id: u64) -> Value {
        loop {
            let reply = self.next(id);
            if reply["progress"].is_null() {
                return reply;
            }
        }
    }
}

struct Harness {
    bridge: Bridge,
    replies: Replies,
}

impl Harness {
    fn send(&mut self, message: &Value, path: Option<&Path>) -> u64 {
        let tx = self.replies.tx.clone();
        self.bridge.dispatch_with_destination(
            &message.to_string(),
            path.map(Path::to_path_buf),
            move |v| {
                let _ = tx.send(v);
            },
        );
        message["id"].as_u64().unwrap()
    }

    fn call(&mut self, message: &Value, path: Option<&Path>) -> Value {
        let id = self.send(message, path);
        self.replies.settle(id)
    }
}

fn open() -> Harness {
    let mut app = Harness {
        bridge: Bridge::default(),
        replies: Replies::new(),
    };
    for message in [
        json!({"id":1,"db":"a","op":"open","url":":memory:"}),
        json!({"id":2,"db":"a","op":"query","sql":
            "CREATE TABLE n(id INTEGER PRIMARY KEY); WITH RECURSIVE r(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM r WHERE i<1500) INSERT INTO n SELECT i FROM r"}),
    ] {
        let reply = app.call(&message, None);
        assert!(reply["error"].is_null(), "{reply}");
    }
    app
}

#[test]
fn a_running_export_reports_progress_and_cancels_cleanly() {
    let folder = Folder::new("cancel");
    let path = folder.0.join("out.ndjson");
    fs::write(&path, "previous").unwrap();
    let mut app = open();
    let export = json!({"id":3,"db":"a","op":"exportquery","sql":ENDLESS,"format":"ndjson"});
    let running = app.send(&export, Some(&path));
    let first = app.replies.next(running);
    assert_eq!(first["id"], 3);
    assert!(first["progress"]["rows"].as_u64().unwrap() > 0, "{first}");
    assert_eq!(folder.entries().len(), 2);
    let cancel = json!({"id":4,"db":"a","op":"cancel","requestId":3});
    let cancelled = app.call(&cancel, None);
    assert_eq!(cancelled["data"]["state"], "running");
    let reply = app.replies.settle(running);
    assert_eq!(reply["cancelled"], true, "{reply}");
    assert_eq!(fs::read_to_string(&path).unwrap(), "previous");
    assert_eq!(folder.entries(), ["out.ndjson"]);
    // The connection stays usable, and the same export can run to the end.
    let small = json!({"id":5,"db":"a","op":"exporttable","table":"n","target":"\"main\".\"n\"","format":"ndjson"});
    let reply = app.call(&small, Some(&path));
    assert_eq!(reply["data"]["rows"], 1500, "{reply}");
    assert_eq!(fs::read_to_string(&path).unwrap().lines().count(), 1500);
}

#[test]
fn a_queued_export_never_starts_once_cancelled() {
    let folder = Folder::new("queued");
    let (first, second) = (folder.0.join("one.csv"), folder.0.join("two.csv"));
    let mut app = open();
    let running = app.send(
        &json!({"id":3,"db":"a","op":"exportquery","sql":ENDLESS,"format":"csv"}),
        Some(&first),
    );
    app.replies.next(running);
    let waiting = app.send(
        &json!({"id":4,"db":"a","op":"exportquery","sql":"select 1","format":"csv"}),
        Some(&second),
    );
    for (id, target, state) in [(5, 4, "queued"), (6, 3, "running")] {
        let cancel = json!({"id":id,"db":"a","op":"cancel","requestId":target});
        let reply = app.call(&cancel, None);
        assert_eq!(reply["data"]["state"], state);
    }
    assert_eq!(app.replies.settle(running)["cancelled"], true);
    assert_eq!(app.replies.settle(waiting)["cancelled"], true);
    assert!(folder.entries().is_empty(), "{:?}", folder.entries());
}

#[test]
fn a_destination_in_the_message_is_ignored() {
    let folder = Folder::new("path");
    let path = folder.0.join("sneaky.csv");
    let mut app = open();
    for op in ["exportquery", "exporttable"] {
        let message = json!({"id":3,"db":"a","op":op,"sql":"select 1","table":"n",
            "target":"\"main\".\"n\"","destination":path,"path":path});
        let reply = app.call(&message, None);
        assert_eq!(reply["error"], "Choose a destination first.");
    }
    let unknown = json!({"id":4,"db":"a","op":"exportquery","sql":"select 1","format":"../evil"});
    let reply = app.call(&unknown, Some(&path));
    assert!(reply["error"].is_string());
    assert!(folder.entries().is_empty());
}

/// A read only connection exports what it can read, and refuses anything else
/// before a file exists.
#[test]
fn a_read_only_connection_exports_reads_and_refuses_the_rest() {
    let folder = Folder::new("read-only");
    let source = Folder::new("read-only-source");
    let file = source.0.join("data.sqlite");
    let path = folder.0.join("out.ndjson");
    fs::write(&path, "previous").unwrap();
    let mut app = Harness {
        bridge: Bridge::default(),
        replies: Replies::new(),
    };
    for message in [
        json!({"id":1,"db":"rw","op":"open","url":file}),
        json!({"id":2,"db":"rw","op":"query","sql":"CREATE TABLE n(id INTEGER PRIMARY KEY); INSERT INTO n VALUES (1),(2)"}),
        json!({"id":3,"db":"ro","op":"open","url":file,"readOnly":true}),
    ] {
        let reply = app.call(&message, None);
        assert!(reply["error"].is_null(), "{reply}");
    }
    let export = |id: u64, sql: &str| json!({"id":id,"db":"ro","op":"exportquery","sql":sql,"format":"ndjson"});
    for (id, sql) in [
        (4, "DELETE FROM n RETURNING id"),
        (5, "SELECT 1; DELETE FROM n"),
        (6, "PRAGMA query_only = OFF"),
        (7, "ATTACH ':memory:' AS other"),
        (8, "WITH q AS (SELECT 1) DELETE FROM n RETURNING id"),
    ] {
        let reply = app.call(&export(id, sql), Some(&path));
        assert!(reply["error"].is_string(), "{sql} returned {reply}");
        assert!(reply["lost"].is_null() && reply["retired"].is_null());
        assert_eq!(folder.entries(), ["out.ndjson"], "{sql}");
        assert_eq!(fs::read_to_string(&path).unwrap(), "previous", "{sql}");
    }
    let reply = app.call(&export(9, "SELECT id FROM n ORDER BY id"), Some(&path));
    assert_eq!(reply["data"]["rows"], 2, "{reply}");
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "{\"id\":1}\n{\"id\":2}\n"
    );
    let table = json!({"id":10,"db":"ro","op":"exporttable","table":"n","target":"\"main\".\"n\"","format":"ndjson"});
    assert_eq!(app.call(&table, Some(&path))["data"]["rows"], 2);
    // Exporting leaves the connection read only.
    let write = json!({"id":11,"db":"ro","op":"query","sql":"DELETE FROM n"});
    assert!(app.call(&write, None)["error"].is_string());
    for (id, db) in [(12, "ro"), (13, "rw")] {
        app.call(&json!({"id":id,"db":db,"op":"close"}), None);
    }
}
