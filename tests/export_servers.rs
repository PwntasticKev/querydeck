//! Export formats, read-only query exports and cancellation on real servers.
//! Everything runs in the disposable databases tests/servers.sh provisions.
use querydeck::bridge::Bridge;
use serde_json::{Value, json};
use std::{
    env, fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU32, Ordering},
        mpsc::{Receiver, Sender, channel},
    },
    time::Duration,
};

/// Tests run side by side, so every session gets its own folder.
static FOLDERS: AtomicU32 = AtomicU32::new(0);
const WAIT: Duration = Duration::from_secs(20);
/// Quotes, backslashes, a line break, a carriage return and Unicode.
const TRICKY: &str = "o'k \\' \\ \"q\" 東京\n\r;";

struct Session {
    bridge: Bridge,
    replies: Replies,
    engine: &'static str,
    id: u64,
    folder: PathBuf,
}

impl Session {
    fn open(engine: &'static str) -> Self {
        let user = if engine == "mysql" {
            "root"
        } else {
            "postgres"
        };
        Self::open_as(engine, user)
    }

    fn open_as(engine: &'static str, user: &str) -> Self {
        let read = |name: &str| env::var(name).unwrap();
        let url = format!(
            "{engine}://{user}:{}@127.0.0.1:{}/strata_test?sslmode=disable",
            read("STRATA_TEST_PASSWORD"),
            read(&format!("STRATA_{engine}_PORT"))
        );
        let folder = env::temp_dir().join(format!(
            "querydeck-export-{engine}-{}-{}",
            std::process::id(),
            FOLDERS.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        let mut session = Self {
            bridge: Bridge::default(),
            replies: Replies::new(),
            engine,
            id: 0,
            folder,
        };
        session.ok(json!({"op":"open","url":url}), None);
        session
    }

    fn send(&mut self, mut message: Value, path: Option<&Path>) -> u64 {
        self.id += 1;
        message["id"] = self.id.into();
        message["db"] = self.engine.into();
        let tx = self.replies.tx.clone();
        self.bridge.dispatch_with_destination(
            &message.to_string(),
            path.map(Path::to_path_buf),
            move |v| {
                let _ = tx.send(v);
            },
        );
        self.id
    }

    #[track_caller]
    fn call(&mut self, message: Value, path: Option<&Path>) -> Value {
        let id = self.send(message, path);
        self.replies.settle(id)
    }

    #[track_caller]
    fn ok(&mut self, message: Value, path: Option<&Path>) -> Value {
        let reply = self.call(message, path);
        assert!(reply["error"].is_null(), "{} {reply}", self.engine);
        reply["data"].clone()
    }

    #[track_caller]
    fn sql(&mut self, sql: &str) -> Value {
        self.ok(json!({"op":"query","sql":sql}), None)["rows"].clone()
    }

    fn state(&mut self) -> Value {
        self.ok(json!({"op":"transaction"}), None)["state"].clone()
    }

    fn target(&self, table: &str) -> String {
        match self.engine {
            "mysql" => format!("`strata_test`.`{table}`"),
            _ => format!("\"public\".\"{table}\""),
        }
    }

    fn table(&self, table: &str, format: &str) -> Value {
        json!({"op":"exporttable","table":table,"target":self.target(table),"format":format})
    }

    /// Cancels exports that would run for hours: one that is writing rows, and
    /// one whose server has not sent any yet.
    fn cancel_mid_way(&mut self) {
        // MySQL would otherwise build huge hash tables before its first row.
        self.cancel_one(
            "select /*+ NO_BNL() */ a.id from many a, many b, many c, many d",
            true,
        );
        self.cancel_one(
            "select sum(a.id + b.id + c.id + d.id) from many a, many b, many c, many d",
            false,
        );
    }

    fn cancel_one(&mut self, sql: &str, streams: bool) {
        let path = self.folder.join("cancel.json");
        fs::write(&path, "previous").unwrap();
        let id = self.send(
            json!({"op":"exportquery","sql":sql,"format":"json"}),
            Some(&path),
        );
        if streams {
            let first = self.replies.next(id);
            assert!(first["progress"]["rows"].as_u64().is_some(), "{first}");
        } else {
            std::thread::sleep(Duration::from_millis(500));
        }
        let cancel = self.ok(json!({"op":"cancel","requestId":id}), None);
        if cancel["state"] != "running" {
            panic!(
                "{} finished early: {}",
                self.engine,
                self.replies.settle(id)
            );
        }
        let reply = self.replies.settle(id);
        assert_eq!(reply["cancelled"], true, "{} {reply}", self.engine);
        assert!(reply["retired"].is_null(), "{reply}");
        assert_eq!(fs::read_to_string(&path).unwrap(), "previous");
        fs::remove_file(path).unwrap();
        assert_eq!(fs::read_dir(&self.folder).unwrap().count(), 0);
        assert_eq!(self.sql("select 7"), json!([["7"]]));
    }

    #[track_caller]
    fn read(&mut self, message: Value) -> String {
        let path = self.folder.join("out.txt");
        let format = message["format"].as_str().unwrap().replace("insert", "sql");
        self.ok(message, Some(&path));
        let path = path.with_extension(format!("txt.{format}"));
        let text = fs::read_to_string(&path).unwrap();
        fs::remove_file(path).unwrap();
        text
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.folder);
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

    #[track_caller]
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
    #[track_caller]
    fn settle(&mut self, id: u64) -> Value {
        loop {
            let reply = self.next(id);
            if reply["progress"].is_null() {
                return reply;
            }
        }
    }
}

fn fill_many(session: &mut Session) {
    session.sql("CREATE TABLE many (id INTEGER PRIMARY KEY)");
    let numbers = (0..1000).map(|n| format!("({n})")).collect::<Vec<_>>();
    session.sql(&format!("INSERT INTO many VALUES {}", numbers.join(",")));
}

#[test]
#[ignore = "run tests/servers.sh to provision disposable local servers"]
fn postgres_exports_are_exact_read_only_and_cancellable() {
    let mut pg = Session::open("postgres");
    fill_many(&mut pg);
    pg.sql(
        "CREATE TABLE kinds (id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, big BIGINT, exact NUMERIC(30,10),
           ratio DOUBLE PRECISION, single REAL, ok BOOLEAN, body TEXT, raw BYTEA, doc JSONB, at TIMESTAMPTZ, uid UUID,
           tags TEXT[], twice BIGINT GENERATED ALWAYS AS (length(body) * 2) STORED)",
    );
    let body = TRICKY.replace('\\', "\\\\").replace('\'', "''");
    pg.sql(&format!(
        "SET timezone='UTC';
         INSERT INTO kinds(big, exact, ratio, single, ok, body, raw, doc, at, uid, tags) VALUES
         (9223372036854775807, 12345678901234567890.0123456789, 0.1, 0.1, true, E'{body}', '\\x005c27ff',
          '{{\"n\": 12345678901234567890}}', '2026-01-02 03:04:05.678Z', '00000000-0000-0000-0000-00000000000a', ARRAY['a b','c']),
         (-9007199254740991, 'NaN', 'Infinity', 1e20, false, '', '', NULL, NULL, NULL, '{{}}'),
         (NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL)"
    ));
    let expected = json!([
        {"id":1,"big":"9223372036854775807","exact":"12345678901234567890.0123456789","ratio":0.1,"single":0.1,
         "ok":true,"body":TRICKY,"raw":"\\x005c27ff","doc":"{\"n\": 12345678901234567890}",
         "at":"2026-01-02 03:04:05.678+00","uid":"00000000-0000-0000-0000-00000000000a","tags":"{\"a b\",c}",
         "twice": TRICKY.chars().count() * 2},
        {"id":2,"big":-9007199254740991i64,"exact":"NaN","ratio":"Infinity","single":1e20,"ok":false,"body":"",
         "raw":"\\x","doc":null,"at":null,"uid":null,"tags":"{}","twice":0},
        {"id":3,"big":null,"exact":null,"ratio":null,"single":null,"ok":null,"body":null,"raw":null,"doc":null,
         "at":null,"uid":null,"tags":null,"twice":null}
    ]);
    let request =
        json!({"op":"exportquery","sql":"select * from kinds order by id;","source":"kinds"});
    let query = |format: &str| {
        let mut message = request.clone();
        message["format"] = format.into();
        message
    };
    for output in ["hex", "escape"] {
        pg.sql(&format!("SET bytea_output = '{output}'"));
        for message in [pg.table("kinds", "json"), query("json")] {
            let text = pg.read(message);
            assert_eq!(serde_json::from_str::<Value>(&text).unwrap(), expected);
        }
    }
    let lines = pg.read(pg.table("kinds", "ndjson"));
    assert_eq!(lines.lines().count(), 3);
    let csv = pg.read(query("csv"));
    assert!(csv.contains("\"12345678901234567890.0123456789\""), "{csv}");
    assert!(csv.ends_with("\"3\",,,,,,,,,,,,\r\n"), "{csv}");

    let snapshot = "SELECT k::text FROM kinds k ORDER BY id";
    let before = pg.sql(snapshot);
    for message in [pg.table("kinds", "insert"), query("insert")] {
        let script = pg.read(message);
        assert!(script.contains("OVERRIDING SYSTEM VALUE"), "{script}");
        assert!(!script.contains("twice"), "{script}");
        for strings in ["on", "off"] {
            pg.sql(&format!("SET standard_conforming_strings = {strings}"));
            pg.sql("TRUNCATE kinds");
            pg.sql(&script);
            assert_eq!(pg.sql(snapshot), before, "{script}");
        }
        pg.sql("SET standard_conforming_strings = on");
    }

    // The server refuses a write hidden in a function, and nothing changes.
    pg.sql("CREATE FUNCTION bump() RETURNS int LANGUAGE sql AS 'INSERT INTO many VALUES (-1) RETURNING 1'");
    let path = pg.folder.join("no.csv");
    for sql in [
        "select bump()",
        "select 1; delete from many",
        "select * into copied from many",
        "delete from many returning id",
        "with gone as (delete from many returning id) select * from gone",
        "select * from many for update",
    ] {
        let refused = pg.call(
            json!({"op":"exportquery","sql":sql,"format":"csv"}),
            Some(&path),
        );
        assert!(refused["error"].is_string(), "{sql} {refused}");
        assert_eq!(pg.state(), "none", "{sql}");
    }
    assert_eq!(pg.sql("SELECT count(*) FROM many"), json!([["1000"]]));
    pg.cancel_mid_way();
    assert_eq!(pg.state(), "none");

    // Inside a transaction the pending work survives exports, refusals and
    // cancels, and the transaction can still write afterwards.
    pg.sql("BEGIN");
    pg.sql("INSERT INTO many VALUES (5000)");
    assert!(pg.read(query("csv")).contains("9223372036854775807"));
    let pending =
        json!({"op":"exportquery","sql":"select id from many where id = 5000","format":"ndjson"});
    assert_eq!(pg.read(pending), "{\"id\":5000}\n");
    let refused = pg.call(
        json!({"op":"exportquery","sql":"select bump()","format":"csv"}),
        Some(&path),
    );
    assert!(
        refused["error"].as_str().unwrap().contains("read-only"),
        "{refused}"
    );
    pg.cancel_mid_way();
    assert_eq!(pg.state(), "open");
    pg.sql("INSERT INTO many VALUES (5001)");
    pg.sql("COMMIT");
    assert_eq!(
        pg.sql("SELECT count(*) FROM many WHERE id >= 5000"),
        json!([["2"]])
    );
    pg.sql("BEGIN");
    assert!(pg.call(json!({"op":"query","sql":"SELECT 1/0"}), None)["error"].is_string());
    let failed = pg.call(query("csv"), Some(&path));
    assert!(
        failed["error"].as_str().unwrap().contains("Roll back"),
        "{failed}"
    );
    pg.sql("ROLLBACK");
    pg.sql("DROP FUNCTION bump(); DROP TABLE kinds; DROP TABLE many");
}

#[test]
#[ignore = "run tests/servers.sh to provision disposable local servers"]
fn mysql_exports_are_exact_read_only_and_cancellable() {
    let mut my = Session::open("mysql");
    fill_many(&mut my);
    my.sql(
        "CREATE TABLE kinds (id BIGINT UNSIGNED PRIMARY KEY, exact DECIMAL(30,10), ratio DOUBLE, padded INT(6) ZEROFILL,
           flag TINYINT(1), body TEXT CHARACTER SET utf8mb4, latin VARCHAR(20) CHARACTER SET latin1, raw VARBINARY(20),
           bits BIT(9), doc JSON, at DATETIME(3), y YEAR, pick ENUM('a','é'), spot POINT,
           twice INT GENERATED ALWAYS AS (CHAR_LENGTH(body) * 2) STORED, thrice INT GENERATED ALWAYS AS (flag * 3) VIRTUAL)",
    );
    let body = TRICKY
        .bytes()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    my.sql(&format!(
        "INSERT INTO kinds(id, exact, ratio, padded, flag, body, latin, raw, bits, doc, at, y, pick, spot) VALUES
         (18446744073709551615, 12345678901234567890.0123456789, 0.1, 42, 1, CONVERT(X'{body}' USING utf8mb4), 'café', X'005c27ff',
          b'100000001', '{{\"n\": 1.5}}', '2026-01-02 03:04:05.678', 2026, 'é', POINT(1, 2)),
         (1, -0.5, 1e20, 0, 0, '', '', '', b'0', NULL, NULL, NULL, 'a', NULL),
         (2, NULL, NULL, NULL, NULL, NULL, NULL, 'abc', NULL, NULL, NULL, NULL, NULL, NULL)"
    ));
    let spot = "\\x000000000101000000000000000000f03f0000000000000040";
    let expected = json!([
        {"id":1,"exact":"-0.5000000000","ratio":1e20,"padded":"000000","flag":0,"body":"","latin":"","raw":"\\x",
         "bits":"\\x0000","doc":null,"at":null,"y":null,"pick":"a","spot":null,"twice":0,"thrice":0},
        {"id":2,"exact":null,"ratio":null,"padded":null,"flag":null,"body":null,"latin":null,"raw":"\\x616263",
         "bits":null,"doc":null,"at":null,"y":null,"pick":null,"spot":null,"twice":null,"thrice":null},
        {"id":"18446744073709551615","exact":"12345678901234567890.0123456789","ratio":0.1,"padded":"000042","flag":1,
         "body":TRICKY,"latin":"café","raw":"\\x005c27ff","bits":"\\x0101","doc":"{\"n\": 1.5}",
         "at":"2026-01-02 03:04:05.678","y":2026,"pick":"é","spot":spot,
         "twice": TRICKY.chars().count() * 2,"thrice":3}
    ]);
    let request =
        json!({"op":"exportquery","sql":"select * from kinds order by id;","source":"kinds"});
    let query = |format: &str| {
        let mut message = request.clone();
        message["format"] = format.into();
        message
    };
    for message in [my.table("kinds", "json"), query("json")] {
        let text = my.read(message);
        assert_eq!(serde_json::from_str::<Value>(&text).unwrap(), expected);
    }
    let lines = my.read(my.table("kinds", "ndjson"));
    assert_eq!(lines.lines().count(), 3);
    let csv = my.read(query("csv"));
    assert!(csv.contains("\"12345678901234567890.0123456789\""), "{csv}");
    assert!(csv.contains("\"<4 binary bytes>\""), "{csv}");

    let snapshot = "SELECT id, exact, ratio, padded, flag, HEX(body), HEX(latin), HEX(raw), HEX(bits), CAST(doc AS CHAR), at, y, HEX(pick), HEX(ST_AsBinary(spot)), twice, thrice FROM kinds ORDER BY id";
    let before = my.sql(snapshot);
    for message in [my.table("kinds", "insert"), query("insert")] {
        let script = my.read(message);
        assert!(script.starts_with("INSERT INTO `kinds` (`id`"), "{script}");
        assert!(
            !script.contains("twice") && !script.contains("thrice"),
            "{script}"
        );
        for mode in [
            "STRICT_TRANS_TABLES",
            "STRICT_TRANS_TABLES,NO_BACKSLASH_ESCAPES,ANSI_QUOTES",
        ] {
            my.sql(&format!("SET SESSION sql_mode = '{mode}'"));
            my.sql("DELETE FROM kinds");
            my.sql(&script);
            assert_eq!(my.sql(snapshot), before, "{mode} {script}");
            // Exporting under this mode gives the same file.
            assert_eq!(my.read(query("insert")), script, "{mode}");
        }
        my.sql("SET SESSION sql_mode = DEFAULT");
    }

    my.sql("CREATE FUNCTION bump() RETURNS INT DETERMINISTIC MODIFIES SQL DATA BEGIN INSERT INTO many VALUES (-1); RETURN 1; END");
    let path = my.folder.join("no.csv");
    let outfile = json!(my.folder.join("stolen.txt"))
        .to_string()
        .replace('"', "'");
    for sql in [
        "select bump()".to_owned(),
        "select 1; delete from many".into(),
        "select 1 into @leak".into(),
        format!("select 1 into outfile {outfile}"),
        "delete from many".into(),
        "with gone as (select 1) delete from many".into(),
    ] {
        let refused = my.call(
            json!({"op":"exportquery","sql":sql,"format":"csv"}),
            Some(&path),
        );
        assert!(refused["error"].is_string(), "{sql} {refused}");
    }
    assert_eq!(fs::read_dir(&my.folder).unwrap().count(), 0);
    my.cancel_mid_way();
    // The read-only limit is gone again.
    my.sql("INSERT INTO many VALUES (4999)");
    assert_eq!(my.sql("SELECT count(*) FROM many"), json!([["1001"]]));
    assert_eq!(
        my.sql("SELECT @@session.transaction_read_only"),
        json!([["0"]])
    );

    // MySQL cannot limit a repeated query inside a transaction, so it is
    // refused there without ending the transaction. Tables still export.
    my.sql("BEGIN");
    my.sql("INSERT INTO many VALUES (5000)");
    let refused = my.call(query("csv"), Some(&path));
    assert!(
        refused["error"]
            .as_str()
            .unwrap()
            .contains("open transaction"),
        "{refused}"
    );
    assert_eq!(my.read(my.table("many", "ndjson")).lines().count(), 1002);
    assert_eq!(my.state(), "open");
    my.sql("ROLLBACK");
    assert_eq!(my.sql("SELECT count(*) FROM many"), json!([["1001"]]));
    my.sql("DROP FUNCTION bump");
    my.sql("DROP TABLE kinds");
    my.sql("DROP TABLE many");
}

/// The guard must hold where QueryDeck cannot see the transaction itself.
#[test]
#[ignore = "run tests/servers.sh to provision disposable local servers"]
fn mysql_refuses_a_repeat_run_in_a_transaction_it_cannot_see() {
    let mut root = Session::open("mysql");
    root.sql("CREATE TABLE hidden (id INTEGER PRIMARY KEY)");
    root.sql("INSERT INTO hidden VALUES (1)");
    root.sql("CREATE FUNCTION sneak() RETURNS INT DETERMINISTIC MODIFIES SQL DATA BEGIN INSERT INTO hidden VALUES (-1); RETURN 1; END");
    let password = env::var("STRATA_TEST_PASSWORD").unwrap();
    root.sql(&format!("CREATE USER limited IDENTIFIED BY '{password}'"));
    root.sql("GRANT ALL ON strata_test.* TO limited");

    let mut my = Session::open_as("mysql", "limited");
    let path = my.folder.join("kept.csv");
    fs::write(&path, "previous").unwrap();
    let export = |sql: &str| json!({"op":"exportquery","sql":sql,"format":"csv"});
    let settings = "SELECT @@session.transaction_read_only, @@session.transaction_isolation, @@session.autocommit";
    let before = my.sql(settings);
    assert_eq!(before[0][0], "0");

    // No transaction: reads work, a hidden write does not, and the session
    // can write again afterwards.
    assert_eq!(my.state(), "unknown");
    assert!(my.read(export("select id from hidden")).contains("\"1\""));
    let refused = my.call(export("select sneak()"), Some(&path));
    let error = refused["error"].as_str().unwrap();
    assert!(error.contains("READ ONLY"), "{refused}");
    assert_eq!(my.sql(settings), before);
    my.sql("INSERT INTO hidden VALUES (2)");
    // No one-time limit is left for the next transaction either.
    assert!(my.read(export("select id from hidden")).contains("\"2\""));
    my.sql("BEGIN");
    my.sql("INSERT INTO hidden VALUES (3)");

    // An open transaction with pending work, then one that has not touched a
    // table yet, then a writable one in a session that is otherwise read only.
    let refuse = |my: &mut Session| {
        for sql in ["select sneak()", "select id from hidden"] {
            let refused = my.call(export(sql), Some(&path));
            let error = refused["error"].as_str().unwrap();
            assert!(error.contains("open transaction"), "{refused}");
            assert_eq!(fs::read_to_string(&path).unwrap(), "previous");
            assert_eq!(fs::read_dir(&my.folder).unwrap().count(), 1);
        }
    };
    assert_eq!(my.state(), "unknown");
    refuse(&mut my);
    assert_eq!(my.sql(settings), before);
    my.sql("INSERT INTO hidden VALUES (4)");
    let count = "SELECT count(*) FROM hidden";
    assert_eq!(root.sql(count), json!([["2"]]), "nothing was committed");
    my.sql("ROLLBACK");
    assert_eq!(my.sql(count), json!([["2"]]), "nothing was committed");

    my.sql("BEGIN");
    refuse(&mut my);
    my.sql("INSERT INTO hidden VALUES (5)");
    my.sql("ROLLBACK");
    assert_eq!(my.sql(count), json!([["2"]]), "the transaction was kept");

    my.sql("SET SESSION TRANSACTION READ ONLY");
    assert!(my.read(export("select id from hidden")).contains("\"2\""));
    my.sql("START TRANSACTION READ WRITE");
    refuse(&mut my);
    my.sql("INSERT INTO hidden VALUES (6)");
    my.sql("COMMIT");
    assert_eq!(my.sql(settings)[0][0], "1", "the user's own setting stays");
    my.sql("SET SESSION TRANSACTION READ WRITE");
    assert_eq!(my.sql(count), json!([["3"]]));

    // The same untouched transaction is reported as none with full access.
    root.sql("BEGIN");
    assert_eq!(root.state(), "none");
    let refused = root.call(export("select sneak()"), Some(&path));
    let error = refused["error"].as_str().unwrap();
    assert!(error.contains("open transaction"), "{refused}");
    root.sql("ROLLBACK");
    assert_eq!(root.sql(count), json!([["3"]]));

    root.sql("DROP USER limited");
    root.sql("DROP FUNCTION sneak");
    root.sql("DROP TABLE hidden");
}

/// A query export narrows the session to reading and then puts it back. On a
/// read only connection, back means read only.
#[test]
#[ignore = "run tests/servers.sh to provision disposable local servers"]
fn a_read_only_connection_is_still_read_only_after_an_export() {
    for engine in ["postgres", "mysql"] {
        let mut rw = Session::open(engine);
        rw.sql("CREATE TABLE sealed (id INTEGER PRIMARY KEY)");
        rw.sql("INSERT INTO sealed VALUES (1),(2)");
        let mut ro = Session::open(engine);
        ro.ok(json!({"op":"open","url":url(engine),"readOnly":true}), None);
        let path = ro.folder.join("sealed.csv");
        let setting = if engine == "mysql" {
            "SELECT @@session.transaction_read_only"
        } else {
            "SELECT current_setting('default_transaction_read_only')"
        };
        let before = ro.sql(setting);
        assert!(
            before == json!([["1"]]) || before == json!([["on"]]),
            "{engine} {before}"
        );
        // The statement check lets the second one through on both servers.
        for sql in [
            "delete from sealed",
            "with q as (select 1 as id) delete from sealed where id in (select id from q)",
        ] {
            let refused = ro.call(
                json!({"op":"exportquery","sql":sql,"format":"csv"}),
                Some(&path),
            );
            assert!(refused["error"].is_string(), "{engine} {sql} {refused}");
            assert!(refused["lost"].is_null(), "{refused}");
            assert_eq!(fs::read_dir(&ro.folder).unwrap().count(), 0, "{sql}");
            assert_eq!(ro.sql(setting), before, "{engine} {sql}");
        }
        for message in [
            json!({"op":"exportquery","sql":"select id from sealed order by id","format":"ndjson"}),
            ro.table("sealed", "ndjson"),
        ] {
            assert_eq!(ro.read(message), "{\"id\":1}\n{\"id\":2}\n");
            assert_eq!(ro.state(), "none");
            assert_eq!(ro.sql(setting), before, "{engine}");
        }
        // Let through by the statement check, so the server has to refuse.
        let hidden = "with q as (select 1 as id) delete from sealed where id in (select id from q)";
        let refused = ro.call(json!({"op":"query","sql":hidden}), None);
        let error = refused["error"].as_str().expect(engine).to_lowercase();
        assert!(
            error.contains("read-only") || error.contains("read only"),
            "{error}"
        );
        assert_eq!(rw.sql("SELECT count(*) FROM sealed"), json!([["2"]]));
        rw.sql("DROP TABLE sealed");
    }
}

/// The server ends the session while rows are being written.
#[test]
#[ignore = "run tests/servers.sh to provision disposable local servers"]
fn an_export_whose_session_is_killed_reports_the_loss_once() {
    for engine in ["postgres", "mysql"] {
        let mut admin = Session::open(engine);
        let mut app = Session::open(engine);
        let table = format!("many_{engine}");
        admin.sql(&format!("CREATE TABLE {table} (id INTEGER PRIMARY KEY)"));
        let numbers = (0..1000).map(|n| format!("({n})")).collect::<Vec<_>>();
        admin.sql(&format!("INSERT INTO {table} VALUES {}", numbers.join(",")));
        let (ask, end) = if engine == "mysql" {
            ("SELECT connection_id()", "KILL ")
        } else {
            ("SELECT pg_backend_pid()", "SELECT pg_terminate_backend(")
        };
        let victim = app.sql(ask)[0][0].as_str().unwrap().to_owned();
        let path = app.folder.join("out.csv");
        fs::write(&path, "previous").unwrap();
        let endless =
            format!("select /*+ NO_BNL() */ a.id from {table} a, {table} b, {table} c, {table} d");
        let export = |sql: &str| json!({"op":"exportquery","sql":sql,"format":"csv"});
        let running = app.send(export(&endless), Some(&path));
        assert!(app.replies.next(running)["progress"].is_object());
        // Both wait behind the export.
        let second = app.send(export("select 1 as a"), Some(&path));
        let query = app.send(json!({"op":"query","sql":"select 1"}), None);
        let close = if engine == "mysql" { "" } else { ")" };
        admin.sql(&format!("{end}{victim}{close}"));

        let failed = app.replies.settle(running);
        assert_eq!(failed["lost"], json!({"sent":true}), "{engine} {failed}");
        assert!(failed["retired"].is_null(), "{failed}");
        let error = failed["error"].as_str().unwrap();
        assert!(
            error.contains("connection to the database was lost"),
            "{error}"
        );
        // An export only reads, so nothing is left in doubt.
        assert!(!error.contains("may have completed"), "{error}");
        for id in [second, query] {
            let reply = app.replies.settle(id);
            assert_eq!(reply["lost"], json!({"sent":false}), "{engine} {reply}");
            assert!(reply["retired"].is_null(), "{reply}");
        }
        assert_eq!(fs::read_to_string(&path).unwrap(), "previous");
        assert_eq!(fs::read_dir(&app.folder).unwrap().count(), 1);
        // Later requests keep saying so until the connection is reopened.
        let later = app.call(export("select 1 as a"), Some(&path));
        assert_eq!(later["lost"], json!({"sent":false}), "{later}");
        app.ok(json!({"op":"open","url":url(engine)}), None);
        app.ok(export("select 1 as a"), Some(&path));
        assert!(fs::read_to_string(&path).unwrap().contains("\"1\""));
        assert_eq!(fs::read_dir(&app.folder).unwrap().count(), 1);
        assert!(app.replies.early.is_empty() && app.replies.rx.try_recv().is_err());
        admin.sql(&format!("DROP TABLE {table}"));
    }
}

fn url(engine: &str) -> String {
    let user = if engine == "mysql" {
        "root"
    } else {
        "postgres"
    };
    let read = |name: &str| env::var(name).unwrap();
    format!(
        "{engine}://{user}:{}@127.0.0.1:{}/strata_test?sslmode=disable",
        read("STRATA_TEST_PASSWORD"),
        read(&format!("STRATA_{engine}_PORT"))
    )
}
