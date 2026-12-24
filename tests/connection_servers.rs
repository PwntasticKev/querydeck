//! Read only sessions and lost sessions on real servers. Run by
//! tests/servers.sh against disposable local databases.
use mysql::prelude::Queryable;
use querydeck::bridge::Bridge;
use serde_json::{Value, json};
use std::{
    env,
    io::{Read, Write},
    net::{Shutdown, TcpListener, TcpStream},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{Receiver, Sender, channel},
    },
    thread,
    time::{Duration, Instant},
};

const ENGINES: [&str; 2] = ["postgres", "mysql"];

fn port(engine: &str) -> u16 {
    env::var(format!("STRATA_{engine}_PORT"))
        .unwrap()
        .parse()
        .unwrap()
}

fn url(engine: &str, port: u16) -> String {
    let password = env::var("STRATA_TEST_PASSWORD").unwrap();
    let user = if engine == "mysql" {
        "root"
    } else {
        "postgres"
    };
    format!("{engine}://{user}:{password}@127.0.0.1:{port}/strata_test?sslmode=disable")
}

struct Harness {
    bridge: Bridge,
    tx: Sender<Value>,
    rx: Receiver<Value>,
}

impl Harness {
    fn new() -> Self {
        Self::checking_after(Duration::from_secs(30))
    }

    fn checking_after(idle: Duration) -> Self {
        let (tx, rx) = channel();
        Self {
            bridge: Bridge::checking_after(idle),
            tx,
            rx,
        }
    }

    fn send(&mut self, db: &str, mut message: Value) {
        let tx = self.tx.clone();
        message["id"] = json!(1);
        message["db"] = json!(db);
        self.bridge
            .dispatch(&message.to_string(), move |reply| tx.send(reply).unwrap());
    }

    fn call(&mut self, db: &str, message: Value) -> Value {
        self.send(db, message);
        self.reply()
    }

    fn reply(&mut self) -> Value {
        self.rx
            .recv_timeout(Duration::from_secs(20))
            .expect("no reply")
    }

    fn open(&mut self, db: &str, url: &str, read_only: bool) {
        let reply = self.call(db, json!({"op":"open","url":url,"readOnly":read_only}));
        assert!(reply["error"].is_null(), "{reply}");
    }

    fn query(&mut self, db: &str, sql: &str) -> Value {
        self.call(db, json!({"op":"query","sql":sql}))
    }

    /// Runs a script that must succeed and returns its last first cell.
    fn value(&mut self, db: &str, sql: &str) -> String {
        let reply = self.query(db, sql);
        assert!(reply["error"].is_null(), "{sql} returned {reply}");
        reply["data"]["rows"][0][0]
            .as_str()
            .unwrap_or_default()
            .to_owned()
    }

    fn kill(&mut self, engine: &str, victim: &str) {
        let ask = if engine == "mysql" {
            "SELECT connection_id()"
        } else {
            "SELECT pg_backend_pid()"
        };
        let id = self.value(victim, ask);
        self.value("admin", &end_session(engine, &id));
        // Give the server a moment to close its side.
        thread::sleep(Duration::from_millis(200));
    }
}

fn end_session(engine: &str, id: &str) -> String {
    if engine == "mysql" {
        format!("KILL {id}")
    } else {
        format!("SELECT pg_terminate_backend({id})")
    }
}

fn lost(reply: &Value, sent: bool) -> String {
    let error = reply["error"].as_str().unwrap_or_else(|| panic!("{reply}"));
    assert_eq!(reply["lost"], json!({"sent":sent}), "{reply}");
    error.to_owned()
}

#[test]
#[ignore = "run tests/servers.sh to provision two disposable local servers"]
fn read_only_sessions_refuse_writes_on_the_server() {
    for engine in ENGINES {
        let mut h = Harness::new();
        let url = url(engine, port(engine));
        h.open("rw", &url, false);
        h.value(
            "rw",
            "CREATE TABLE guarded (id INTEGER PRIMARY KEY, body VARCHAR(20))",
        );
        h.value("rw", "INSERT INTO guarded VALUES (1, 'keep')");
        h.open("ro", &url, true);
        let page = h.call("ro", json!({"op":"page","table":"guarded","offset":0}));
        assert_eq!(page["data"]["rows"], json!([["1", "keep"]]), "{page}");
        assert_eq!(h.value("ro", "BEGIN; SELECT count(*) FROM guarded"), "1");
        let state = h.call("ro", json!({"op":"transaction"}));
        assert_ne!(state["data"]["state"], "none", "{engine} {state}");
        h.call("ro", json!({"op":"endtransaction","commit":false}));

        for sql in ["DELETE FROM guarded", "SELECT 1; DROP TABLE guarded"] {
            let reply = h.query("ro", sql);
            let error = reply["error"].as_str().expect(sql);
            assert!(error.contains("Nothing was sent"), "{error}");
        }
        for action in [
            json!({"op":"edit","table":"guarded","keys":[["id","1"]],"column":"body","old":"keep","value":"no"}),
            json!({"op":"previewcolumn","table":"guarded","change":{"kind":"add","name":"x","type":"text"}}),
        ] {
            let reply = h.call("ro", action);
            assert!(
                reply["error"].as_str().unwrap().contains("read only"),
                "{reply}"
            );
        }
        // The statement check lets these through. The server has to refuse.
        let hidden: &[&str] = if engine == "postgres" {
            &[
                "WITH d AS (DELETE FROM guarded RETURNING *) SELECT * FROM d",
                "SELECT * INTO copied FROM guarded",
                "EXPLAIN ANALYZE DELETE FROM guarded",
                "PREPARE p AS DELETE FROM guarded; EXECUTE p",
                "SELECT set_config('transaction_' || 'read_only', 'off', true); WITH d AS (DELETE FROM guarded RETURNING *) SELECT * FROM d",
            ]
        } else {
            &[
                "WITH q AS (SELECT 1 AS id) DELETE FROM guarded WHERE id IN (SELECT id FROM q)",
                "WITH q AS (SELECT 1 AS id) UPDATE guarded SET body = 'no'",
            ]
        };
        for sql in hidden {
            let reply = h.query("ro", sql);
            let error = reply["error"]
                .as_str()
                .unwrap_or_else(|| panic!("{sql} {reply}"));
            assert!(
                error.to_lowercase().contains("read-only")
                    || error.contains("READ ONLY")
                    || error.contains("before any query"),
                "{error}"
            );
        }
        if engine == "postgres" {
            // Hiding the setting's name turns the default off, but only until
            // the next script sets it again.
            h.value(
                "ro",
                "SELECT set_config('default_transaction_' || 'read_only', 'off', false)",
            );
            let reply = h.query(
                "ro",
                "WITH d AS (DELETE FROM guarded RETURNING *) SELECT * FROM d",
            );
            assert!(
                reply["error"].as_str().unwrap().contains("read-only"),
                "{reply}"
            );
        }
        assert_eq!(
            h.value("rw", "SELECT count(*) FROM guarded WHERE body = 'keep'"),
            "1"
        );
        h.value("rw", "DROP TABLE guarded");
    }
}

// What the server setting covers by itself, without QueryDeck's check.
#[test]
#[ignore = "run tests/servers.sh to provision two disposable local servers"]
fn mysql_read_only_covers_schema_changes() {
    let server = url("mysql", port("mysql"));
    let opts = mysql::Opts::from_url(server.trim_end_matches("?sslmode=disable")).unwrap();
    let mut conn = mysql::Conn::new(opts).unwrap();
    conn.query_drop("CREATE TABLE covered (id INTEGER PRIMARY KEY)")
        .unwrap();
    conn.query_drop("SET SESSION TRANSACTION READ ONLY")
        .unwrap();
    for sql in [
        "INSERT INTO covered VALUES (1)",
        "TRUNCATE TABLE covered",
        "ALTER TABLE covered ADD body INTEGER",
        "DROP TABLE covered",
        "CREATE TABLE extra (id INTEGER)",
    ] {
        let error = conn.query_drop(sql).expect_err(sql).to_string();
        assert!(error.contains("READ ONLY"), "{sql}: {error}");
    }
    conn.query_drop("SET SESSION TRANSACTION READ WRITE")
        .unwrap();
    conn.query_drop("DROP TABLE covered").unwrap();
}

#[test]
#[ignore = "run tests/servers.sh to provision two disposable local servers"]
fn a_killed_session_is_reported_and_never_replaced() {
    for engine in ENGINES {
        let mut h = Harness::new();
        let url = url(engine, port(engine));
        h.open("admin", &url, false);
        h.open("app", &url, false);
        h.value("app", "CREATE TABLE pending (id INTEGER PRIMARY KEY)");
        h.value("app", "BEGIN");
        h.value("app", "INSERT INTO pending VALUES (1)");
        h.kill(engine, "app");
        // The request was handed to the driver, so the outcome is unknown.
        let error = lost(&h.query("app", "INSERT INTO pending VALUES (2)"), true);
        assert!(error.contains("may have completed"), "{error}");
        assert!(error.contains("Details: "), "{error}");
        // Nothing reconnects by itself, and nothing else is sent.
        for op in [
            json!({"op":"query","sql":"INSERT INTO pending VALUES (3)"}),
            json!({"op":"catalog"}),
            json!({"op":"transaction"}),
        ] {
            assert!(lost(&h.call("app", op), false).contains("not sent"));
        }
        assert_eq!(
            h.value("admin", "SELECT count(*) FROM pending"),
            "0",
            "{engine}"
        );
        h.open("app", &url, false);
        let state = h.call("app", json!({"op":"transaction"}));
        assert_eq!(state["data"]["state"], "none", "{state}");
        assert_eq!(h.value("app", "SELECT count(*) FROM pending"), "0");
        h.value("app", "DROP TABLE pending");
        // An ordinary error leaves the session alone.
        let reply = h.query("app", "SELECT * FROM missing_relation");
        assert!(
            reply["error"].is_string() && reply["lost"].is_null(),
            "{reply}"
        );
        assert_eq!(h.value("app", "SELECT 5"), "5");
    }
}

#[test]
#[ignore = "run tests/servers.sh to provision two disposable local servers"]
fn a_session_killed_while_a_query_runs_is_reported() {
    for engine in ENGINES {
        let mut h = Harness::new();
        let url = url(engine, port(engine));
        h.open("admin", &url, false);
        h.open("app", &url, false);
        let (id, sleep) = if engine == "mysql" {
            ("SELECT connection_id()", "SELECT sleep(10)")
        } else {
            ("SELECT pg_backend_pid()", "SELECT pg_sleep(10)")
        };
        let id = h.value("app", id);
        h.send("app", json!({"op":"query","sql":sleep}));
        thread::sleep(Duration::from_millis(400));
        h.send(
            "admin",
            json!({"op":"query","sql":end_session(engine, &id)}),
        );
        let replies = [h.reply(), h.reply()];
        let failed = replies.iter().find(|r| r["error"].is_string()).unwrap();
        lost(failed, true);
    }
}

#[test]
#[ignore = "run tests/servers.sh to provision two disposable local servers"]
fn a_server_timeout_is_noticed_before_the_next_statement_is_sent() {
    for engine in ENGINES {
        let mut h = Harness::checking_after(Duration::from_millis(500));
        h.open("app", &url(engine, port(engine)), false);
        // An idle session that is still there keeps working.
        thread::sleep(Duration::from_millis(700));
        assert_eq!(h.value("app", "SELECT 1"), "1");
        let limit = if engine == "mysql" {
            "SET SESSION wait_timeout = 1"
        } else {
            "SET idle_session_timeout = '1s'"
        };
        h.value("app", limit);
        thread::sleep(Duration::from_millis(1800));
        lost(&h.query("app", "SELECT 2"), false);
    }
}

/// Forwards one server port, and can start dropping everything without
/// closing either side, like a VPN that went away.
struct Proxy {
    port: u16,
    dark: Arc<AtomicBool>,
}

impl Proxy {
    fn new(server: u16) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let dark = Arc::new(AtomicBool::new(false));
        let flag = Arc::clone(&dark);
        thread::spawn(move || {
            for client in listener.incoming().map_while(Result::ok) {
                let Ok(server) = TcpStream::connect(("127.0.0.1", server)) else {
                    return;
                };
                let pairs = [
                    (client.try_clone().unwrap(), server.try_clone().unwrap()),
                    (server, client),
                ];
                for (from, to) in pairs {
                    let flag = Arc::clone(&flag);
                    thread::spawn(move || pump(from, to, &flag));
                }
            }
        });
        Self { port, dark }
    }
}

fn pump(mut from: TcpStream, mut to: TcpStream, dark: &AtomicBool) {
    let mut buffer = [0; 16 * 1024];
    while let Ok(count) = from.read(&mut buffer) {
        if count == 0 {
            break;
        }
        if !dark.load(Ordering::Acquire) && to.write_all(&buffer[..count]).is_err() {
            break;
        }
    }
    let _ = to.shutdown(Shutdown::Write);
}

#[test]
#[ignore = "run tests/servers.sh to provision two disposable local servers"]
fn a_silent_network_is_reported_in_seconds_and_the_statement_is_not_sent() {
    for engine in ENGINES {
        let proxy = Proxy::new(port(engine));
        let mut h = Harness::checking_after(Duration::from_millis(100));
        let direct = url(engine, port(engine));
        h.open("admin", &direct, false);
        h.value("admin", "CREATE TABLE silent (id INTEGER PRIMARY KEY)");
        h.open("app", &url(engine, proxy.port), false);
        h.value("app", "INSERT INTO silent VALUES (1)");
        proxy.dark.store(true, Ordering::Release);
        thread::sleep(Duration::from_millis(300));
        let start = Instant::now();
        lost(&h.query("app", "INSERT INTO silent VALUES (2)"), false);
        assert!(
            start.elapsed() < Duration::from_secs(8),
            "{engine} {:?}",
            start.elapsed()
        );
        // The network comes back. Nothing was queued up to run by itself.
        proxy.dark.store(false, Ordering::Release);
        h.open("app", &url(engine, proxy.port), false);
        assert_eq!(
            h.value("app", "SELECT count(*) FROM silent"),
            "1",
            "{engine}"
        );
        h.value("app", "DROP TABLE silent");
    }
}
