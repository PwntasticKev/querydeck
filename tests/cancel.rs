//! Out-of-band cancel through the IPC bridge, SQLite only (no servers).
use querydeck::bridge::Bridge;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::mpsc::{Receiver, Sender, channel},
    thread,
    time::{Duration, Instant},
};

const ENDLESS: &str = "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x < 5000000000) SELECT count(*) FROM n";
const WAIT: Duration = Duration::from_secs(10);
const QUIET: Duration = Duration::from_millis(300);

struct Harness {
    bridge: Bridge,
    tx: Sender<Value>,
    rx: Receiver<Value>,
    early: HashMap<u64, Value>,
}

impl Harness {
    fn new() -> Self {
        let (tx, rx) = channel();
        Self {
            bridge: Bridge::default(),
            tx,
            rx,
            early: HashMap::new(),
        }
    }

    fn send(&mut self, message: Value) {
        let tx = self.tx.clone();
        self.bridge
            .dispatch(&message.to_string(), move |reply| tx.send(reply).unwrap());
    }

    fn reply(&mut self, id: u64, within: Duration) -> Option<Value> {
        let deadline = Instant::now() + within;
        loop {
            if let Some(found) = self.early.remove(&id) {
                return Some(found);
            }
            let left = deadline.checked_duration_since(Instant::now())?;
            let reply = self.rx.recv_timeout(left).ok()?;
            let key = reply["id"].as_u64().expect("reply without id");
            self.early.insert(key, reply);
        }
    }

    fn call(&mut self, message: Value) -> Value {
        let id = message["id"].as_u64().unwrap();
        self.send(message);
        self.reply(id, WAIT).expect("no reply")
    }

    fn open(&mut self, db: &str, id: u64) {
        let reply = self.call(json!({"id":id,"db":db,"op":"open","url":":memory:"}));
        assert!(reply["error"].is_null(), "{reply}");
    }

    fn cancel(&mut self, db: &str, id: u64, target: u64) -> Value {
        self.call(json!({"id":id,"db":db,"op":"cancel","requestId":target}))
    }

    fn select(&mut self, db: &str, id: u64, value: u8) {
        let reply =
            self.call(json!({"id":id,"db":db,"op":"query","sql":format!("SELECT {value}")}));
        assert!(reply["error"].is_null(), "{reply}");
        assert_eq!(reply["data"]["rows"], json!([[value.to_string()]]));
    }

    fn start_endless(&mut self, db: &str, id: u64) {
        self.send(json!({"id":id,"db":db,"op":"query","sql":ENDLESS}));
        thread::sleep(QUIET);
        assert!(self.reply(id, QUIET).is_none(), "query {id} ended early");
    }

    fn assert_cancelled(&mut self, id: u64) {
        let reply = self.reply(id, WAIT).expect("cancelled query never replied");
        assert_eq!(reply["error"], "Query cancelled.", "{reply}");
        assert_eq!(reply["cancelled"], true);
    }
}

fn state(reply: &Value) -> &str {
    assert!(reply["error"].is_null(), "{reply}");
    reply["data"]["state"].as_str().unwrap()
}

#[test]
fn running_query_is_cancelled_and_its_id_can_be_reused() {
    let mut h = Harness::new();
    h.open("a", 1);
    h.start_endless("a", 10);
    assert_eq!(state(&h.cancel("a", 11, 10)), "running");
    h.assert_cancelled(10);
    // Same connection, same request id: no leftover interrupt.
    h.select("a", 10, 2);
    h.select("a", 12, 3);
}

#[test]
fn stale_cancel_never_touches_a_later_query() {
    let mut h = Harness::new();
    h.open("a", 1);
    h.select("a", 20, 1);
    h.start_endless("a", 21);
    assert_eq!(state(&h.cancel("a", 22, 20)), "idle");
    assert!(
        h.reply(21, QUIET).is_none(),
        "stale cancel stopped query 21"
    );
    assert_eq!(state(&h.cancel("a", 23, 21)), "running");
    h.assert_cancelled(21);
    assert_eq!(state(&h.cancel("a", 24, 21)), "idle");
    h.select("a", 25, 4);
}

#[test]
fn cancel_is_scoped_to_its_connection() {
    let mut h = Harness::new();
    h.open("a", 1);
    h.open("b", 2);
    h.start_endless("a", 30);
    assert_eq!(state(&h.cancel("b", 31, 30)), "idle");
    assert_eq!(state(&h.cancel("missing", 32, 30)), "idle");
    // The other connection keeps working and the first query keeps running.
    h.select("b", 33, 5);
    assert!(
        h.reply(30, QUIET).is_none(),
        "cross-db cancel stopped query 30"
    );
    assert_eq!(state(&h.cancel("a", 34, 30)), "running");
    h.assert_cancelled(30);
}

#[test]
fn queued_query_is_dropped_without_running() {
    let mut h = Harness::new();
    h.open("a", 1);
    h.start_endless("a", 40);
    h.send(json!({"id":41,"db":"a","op":"query","sql":"CREATE TABLE never(x)"}));
    assert_eq!(state(&h.cancel("a", 42, 41)), "queued");
    assert_eq!(state(&h.cancel("a", 43, 40)), "running");
    h.assert_cancelled(40);
    h.assert_cancelled(41);
    let check = h.call(json!({"id":44,"db":"a","op":"query","sql":"SELECT count(*) FROM sqlite_master WHERE name='never'"}));
    assert_eq!(check["data"]["rows"], json!([["0"]]), "{check}");
}

#[test]
fn only_manual_queries_are_cancellable() {
    let mut h = Harness::new();
    h.open("a", 1);
    // The open request (id 1) is finished and was never a manual query.
    assert_eq!(state(&h.cancel("a", 50, 1)), "idle");
    let malformed = h.call(json!({"id":51,"db":"a","op":"cancel"}));
    assert!(malformed["error"].is_string(), "{malformed}");
    h.select("a", 52, 6);
}

#[test]
fn interrupt_stops_later_statements_but_preserves_committed_work() {
    let mut h = Harness::new();
    h.open("batch", 1);
    let script = format!(
        "CREATE TABLE log(id INTEGER); INSERT INTO log VALUES(1); {ENDLESS}; INSERT INTO log VALUES(2)"
    );
    h.send(json!({"op":"query","db":"batch","id":2,"sql":script}));
    thread::sleep(QUIET);
    assert_eq!(state(&h.cancel("batch", 3, 2)), "running");
    h.assert_cancelled(2);
    let result = h.call(json!({"op":"query","db":"batch","id":4,"sql":"SELECT id FROM log"}));
    assert_eq!(result["data"]["rows"], json!([["1"]]));
}

#[test]
fn close_does_not_orphan_active_or_queued_commands() {
    let mut h = Harness::new();
    h.open("busy", 101);
    h.start_endless("busy", 102);
    h.send(json!({"op":"query","db":"busy","id":103,"sql":"SELECT 103"}));
    let closed = h.call(json!({"id":104,"db":"busy","op":"close"}));
    assert!(closed["error"].is_string());
    assert_eq!(state(&h.cancel("busy", 105, 102)), "running");
    h.assert_cancelled(102);
    assert_eq!(
        h.reply(103, WAIT).unwrap()["data"]["rows"],
        json!([["103"]])
    );
    assert!(h.call(json!({"id":106,"db":"busy","op":"close"}))["error"].is_null());
}
