//! Read only connections through the IPC bridge, on real SQLite files.
use querydeck::bridge::Bridge;
use serde_json::{Value, json};
use std::{
    path::PathBuf,
    sync::mpsc::{Receiver, Sender, channel},
    time::Duration,
};

struct Harness {
    bridge: Bridge,
    folder: PathBuf,
    tx: Sender<Value>,
    rx: Receiver<Value>,
}

impl Harness {
    fn new(label: &str) -> Self {
        let folder = std::env::temp_dir().join(format!(
            "querydeck-read-only-{label}-{}",
            std::process::id()
        ));
        std::fs::create_dir_all(&folder).unwrap();
        let (tx, rx) = channel();
        Self {
            bridge: Bridge::default(),
            folder,
            tx,
            rx,
        }
    }

    fn path(&self, name: &str) -> String {
        self.folder.join(name).display().to_string()
    }

    fn call(&mut self, db: &str, mut message: Value) -> Value {
        let tx = self.tx.clone();
        message["id"] = json!(1);
        message["db"] = json!(db);
        self.bridge
            .dispatch(&message.to_string(), move |reply| tx.send(reply).unwrap());
        self.rx
            .recv_timeout(Duration::from_secs(10))
            .expect("no reply")
    }

    fn query(&mut self, db: &str, sql: &str) -> Value {
        self.call(db, json!({"op":"query","sql":sql}))
    }

    /// A writable session with one table, then a read only one on the file.
    fn seed(&mut self) -> String {
        let file = self.path("data.sqlite");
        let open = self.call("rw", json!({"op":"open","url":file}));
        assert!(open["error"].is_null(), "{open}");
        let made = self.query(
            "rw",
            "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT); INSERT INTO notes VALUES (1, 'keep')",
        );
        assert!(made["error"].is_null(), "{made}");
        let open = self.call("ro", json!({"op":"open","url":file,"readOnly":true}));
        assert!(open["error"].is_null(), "{open}");
        file
    }
}

impl Drop for Harness {
    fn drop(&mut self) {
        // Close the sessions first: Windows keeps open files in place.
        for db in ["rw", "ro", "other"] {
            self.call(db, json!({"op":"close"}));
        }
        for _ in 0..20 {
            if std::fs::remove_dir_all(&self.folder).is_ok() {
                return;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

fn refused(reply: &Value) -> &str {
    let error = reply["error"].as_str().unwrap_or_else(|| panic!("{reply}"));
    assert!(error.contains("read only"), "{error}");
    error
}

#[test]
fn reads_work_and_every_write_path_is_refused() {
    let mut h = Harness::new("paths");
    h.seed();
    let page = h.call("ro", json!({"op":"page","table":"notes","offset":0}));
    assert_eq!(page["data"]["rows"], json!([["1", "keep"]]));
    let read = h.query("ro", "SELECT body FROM notes; SELECT count(*) FROM notes");
    assert_eq!(read["data"]["rows"], json!([["1"]]));
    for sql in [
        "INSERT INTO notes VALUES (2, 'no')",
        "SELECT 1; DELETE FROM notes",
        "DROP TABLE notes",
        "CREATE TEMP TABLE t (a)",
    ] {
        assert!(refused(&h.query("ro", sql)).contains("Nothing was sent"));
    }
    let (target, fields) = (&page["data"]["target"], &page["data"]["fields"]);
    let row = json!({"kind":"insert","target":target,"fields":fields,"values":[["id","2"]]});
    let column = json!({"kind":"add","name":"extra","type":"text"});
    let edit = json!({"op":"edit","table":"notes","keys":[["id","1"]],"column":"body","old":"keep","value":"no"});
    refused(&h.call("ro", edit));
    refused(&h.call(
        "ro",
        json!({"op":"previewrow","table":"notes","change":row}),
    ));
    refused(&h.call(
        "ro",
        json!({"op":"previewcolumn","table":"notes","change":column}),
    ));
    // A writable session's preview does not carry over.
    let preview = h.call(
        "rw",
        json!({"op":"previewrow","table":"notes","change":row}),
    );
    assert!(preview["data"]["sql"].is_string(), "{preview}");
    let apply = json!({"op":"applyrow","table":"notes","change":row,"preview":preview["data"]});
    refused(&h.call("ro", apply));
    let same = h.query("rw", "SELECT * FROM notes");
    assert_eq!(same["data"]["rows"], json!([["1", "keep"]]));
}

// These get past the statement check, so SQLite itself has to refuse them.
#[test]
fn sqlite_refuses_what_the_statement_check_lets_through() {
    let mut h = Harness::new("engine");
    let file = h.seed();
    let other = h.path("other.sqlite");
    assert!(h.call("other", json!({"op":"open","url":other}))["error"].is_null());
    h.query("other", "CREATE TABLE t (a)");
    for sql in [
        "WITH q AS (SELECT 2 AS id) INSERT INTO notes SELECT id, 'no' FROM q".to_owned(),
        "PRAGMA user_version = 7".into(),
        "PRAGMA query_only = OFF; WITH q AS (SELECT 1) DELETE FROM notes".into(),
        format!("ATTACH '{other}' AS other; WITH q AS (SELECT 1) INSERT INTO other.t SELECT 1"),
        format!(
            "ATTACH 'file:{other}?mode=rwc' AS uri; WITH q AS (SELECT 1) INSERT INTO uri.t SELECT 1"
        ),
    ] {
        let reply = h.query("ro", &sql);
        assert!(reply["error"].is_string(), "{sql} returned {reply}");
        assert!(reply["lost"].is_null(), "{reply}");
    }
    let notes = h.query(
        "rw",
        "SELECT count(*), (SELECT user_version FROM pragma_user_version) FROM notes",
    );
    assert_eq!(notes["data"]["rows"], json!([["1", "0"]]), "{file}");
    assert_eq!(
        h.query("other", "SELECT count(*) FROM t")["data"]["rows"],
        json!([["0"]])
    );
}

#[test]
fn read_only_needs_an_existing_file_and_never_creates_one() {
    let mut h = Harness::new("missing");
    let missing = h.path("missing.sqlite");
    for op in ["open", "test"] {
        let reply = h.call("ro", json!({"op":op,"url":missing,"readOnly":true}));
        assert!(reply["error"].is_string(), "{reply}");
        assert!(!std::path::Path::new(&missing).exists());
    }
    let memory = h.call("ro", json!({"op":"open","url":":memory:","readOnly":true}));
    assert!(
        memory["error"].as_str().unwrap().contains("in-memory"),
        "{memory}"
    );
}

#[test]
fn a_connection_is_writable_unless_read_only_is_asked_for() {
    let mut h = Harness::new("default");
    h.seed();
    let write = h.query("rw", "UPDATE notes SET body = 'changed'");
    assert_eq!(write["data"]["affected"], 1, "{write}");
    // The read only session sees the committed change.
    assert_eq!(
        h.query("ro", "SELECT body FROM notes")["data"]["rows"],
        json!([["changed"]])
    );
}

/// SQLite falls back to a read only handle when permissions deny writing.
/// That is not the user's setting, so nothing is checked or refused here.
#[test]
fn an_unwritable_file_opened_normally_is_not_a_read_only_connection() {
    let mut app = Harness::new("unwritable");
    let file = app.seed();
    let writable = std::fs::metadata(&file).unwrap().permissions();
    let mut denied = writable.clone();
    denied.set_readonly(true);
    std::fs::set_permissions(&file, denied).unwrap();
    let mut replies = Vec::new();
    for existing in [false, true] {
        let open = json!({"op":"open","url":file,"existing":existing});
        replies.push((
            app.call("other", open),
            app.query(
                "other",
                "CREATE TEMP TABLE scratch AS SELECT body FROM notes; SELECT body FROM scratch",
            ),
            app.query("other", "UPDATE notes SET body = 'changed'"),
        ));
    }
    std::fs::set_permissions(&file, writable).unwrap();
    for (open, temporary, write) in replies {
        assert!(open["error"].is_null(), "{open}");
        assert_eq!(temporary["data"]["rows"], json!([["keep"]]), "{temporary}");
        let error = write["error"].as_str().unwrap();
        assert!(error.contains("readonly database"), "{error}");
        assert!(!error.contains("Read only"), "{error}");
    }
}
