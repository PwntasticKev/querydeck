use querydeck::bridge::Bridge;
use serde_json::{Value, json};
use std::{env, sync::mpsc, time::Duration};

#[test]
#[ignore = "run tests/servers.sh to provision two disposable local servers"]
fn browse_and_edit_remote_tables() {
    let mut bridge = Bridge::default();
    let (tx, rx) = mpsc::channel();
    for engine in ["postgres", "mysql"] {
        let port = env::var(format!("STRATA_{engine}_PORT"))
            .unwrap()
            .parse::<u16>()
            .unwrap();
        let password = env::var("STRATA_TEST_PASSWORD").unwrap();
        let user = if engine == "mysql" {
            "root"
        } else {
            "postgres"
        };
        let url =
            format!("{engine}://{user}:{password}@127.0.0.1:{port}/strata_test?sslmode=disable");
        let mut request = |action: Value| {
            let tx = tx.clone();
            let message = json!({"id": 1, "db": engine});
            let fields = message
                .as_object()
                .unwrap()
                .iter()
                .chain(action.as_object().unwrap())
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
            bridge.dispatch(&Value::Object(fields).to_string(), move |reply| {
                tx.send(reply).unwrap()
            });
            rx.recv_timeout(Duration::from_secs(12)).unwrap()
        };
        let secure = url.replace("sslmode=disable", "sslmode=require");
        let ca = env::var("STRATA_TEST_CA").unwrap();
        assert!(
            request(json!({"op":"test","url":secure}))["error"].is_string(),
            "{engine} accepted an unknown CA"
        );
        let mut send = |action| {
            let result = request(action);
            assert!(result["error"].is_null(), "{engine} returned {result}");
            result["data"].clone()
        };
        assert!(send(json!({"op":"test","url":url}))["version"].is_string());
        assert!(send(json!({"op":"test","url":secure,"ca":ca}))["version"].is_string());
        send(json!({"op":"open", "url":secure,"ca":ca}));
        for sql in [
            "CREATE TABLE script_test (id INTEGER PRIMARY KEY, body TEXT, doubled INTEGER GENERATED ALWAYS AS (id * 2) STORED)",
            "INSERT INTO script_test(id,body) VALUES (12,'O''Neil'), (34,NULL)",
        ] {
            send(json!({"op":"query", "sql":sql}));
        }
        let script = send(json!({"op":"tablescript","table":"script_test"}));
        send(json!({"op":"query","sql":"DROP TABLE script_test"}));
        send(json!({"op":"query","sql":script["sql"]}));
        assert_eq!(
            send(json!({"op":"query","sql":"SELECT * FROM script_test ORDER BY id"}))["rows"],
            json!([["12", "O'Neil", "24"], ["34", null, "68"]])
        );
        send(json!({"op":"query","sql":"DROP TABLE script_test"}));
        for sql in [
            "CREATE TABLE notes (account INTEGER, id INTEGER, body TEXT, PRIMARY KEY(account, id))",
            "INSERT INTO notes VALUES (1,1,'keep'), (2,1,NULL)",
            "CREATE VIEW drafts AS SELECT * FROM notes WHERE body IS NULL",
        ] {
            send(json!({"op":"query", "sql":sql}));
        }
        let editable =
            send(json!({"op":"query","sql":"SELECT account,id,body FROM notes","source":"notes"}));
        assert!(editable["target"].is_string(), "{editable}");
        assert!(send(json!({"op":"query","sql":"SELECT id,body FROM notes","source":"notes"}))["target"].is_null());
        let catalog = send(json!({"op":"catalog"}));
        assert_eq!(
            catalog["rows"],
            json!([["drafts", "view"], ["notes", "table"]])
        );
        let cols = send(json!({"op":"columns", "table":"notes"}));
        assert_eq!(cols["rows"][0][2], "1");
        assert_eq!(cols["rows"][1][2], "1");
        assert_eq!(cols["rows"][2][2], "0");
        let page = json!({"op":"page", "table":"notes","offset":0});
        let plan = send(json!({"op":"query","sql":"EXPLAIN SELECT body FROM notes WHERE id = 1"}));
        assert!(plan["target"].is_null(), "{plan}");
        if engine == "postgres" {
            assert_eq!(plan["columns"], json!(["QUERY PLAN"]));
            assert!(plan["rows"][0][0].as_str().unwrap().contains("notes"));
        } else {
            let columns = plan["columns"].as_array().unwrap();
            let table = columns.iter().position(|c| c == "table").unwrap();
            assert_eq!(plan["rows"][0][table], "notes");
        }
        let notes = send(page.clone());
        assert_eq!(notes["rows"], json!([["1", "1", "keep"], ["2", "1", null]]));
        assert_eq!(editable["fields"], notes["fields"], "{engine}");
        assert_eq!(editable["fields"], cols["rows"], "{engine}");
        assert_eq!(editable["target"], notes["target"], "{engine}");
        let edit = json!({"op":"edit", "table":"notes", "keys":[["account","2"],["id","1"]],
            "column":"body","old":null,"value":"Zoë's café"});
        send(edit.clone());
        assert_eq!(
            send(page.clone())["rows"],
            json!([["1", "1", "keep"], ["2", "1", "Zoë's café"]])
        );
        assert_eq!(
            send(json!({"op":"page","table":"drafts","offset":0}))["rows"],
            json!([])
        );
        if engine == "postgres" {
            send(
                json!({"op":"query","sql":"ALTER TABLE notes ADD COLUMN pinned BOOLEAN DEFAULT FALSE"}),
            );
            send(
                json!({"op":"edit","table":"notes","keys":[["account","2"],["id","1"]],"column":"pinned","old":"f","value":"true"}),
            );
            assert_eq!(send(page.clone())["rows"][1][3], "t");
        }
        assert!(
            request(edit)["error"].is_string(),
            "expected a stale edit conflict"
        );
        assert_eq!(request(page)["data"]["rows"][1][2], "Zoë's café");
        exercise_columns(engine, &mut request);
        exercise_paging(engine, &mut request);
        exercise_actions(engine, &mut request);
        exercise_transaction(engine, &mut request);
        exercise_details(engine, &mut request);
        exercise_schemas(engine, &mut request);
        if engine == "postgres" {
            exercise_stream(&mut request);
        }
        let invalid = request(json!({"op":"query","sql":"EXPLAIN SELECT * FROM missing_relation"}));
        assert!(invalid["error"].is_string());
        assert!(
            request(json!({"op":"query","sql":"select * from missing_relation"}))["error"]
                .is_string()
        );
        assert_eq!(
            request(json!({"op":"query","sql":"SELECT 1"}))["data"]["rows"][0][0],
            "1"
        );
        if engine == "mysql" {
            let sql = "CREATE TEMPORARY TABLE notes AS SELECT * FROM strata_test.notes";
            let tmp = request(json!({"op":"query","sql":sql}));
            assert!(tmp["error"].is_null(), "{tmp}");
            let shadow =
                request(json!({"op":"query","sql":"SELECT * FROM notes","source":"notes"}));
            assert!(shadow["data"]["readOnlyReason"].is_string(), "{shadow}");
            assert!(shadow["data"]["target"].is_null(), "{shadow}");
            assert!(request(json!({"op":"page","table":"notes","offset":0}))["error"].is_string());
            let attempt = request(
                json!({"op":"edit","table":"notes","keys":[["account","1"],["id","1"]],"column":"body","old":"keep","value":"wrong"}),
            );
            assert!(attempt["error"].is_string(), "{attempt}");
            assert_eq!(
                request(json!({"op":"query","sql":"select body from notes where account=1"}))["data"]
                    ["rows"][0][0],
                "keep"
            );
            request(json!({"op":"query","sql":"USE information_schema"}));
            assert_eq!(request(json!({"op":"scope"}))["data"], "information_schema");
        } else {
            request(json!({"op":"query","sql":"SET search_path TO pg_catalog"}));
            assert!(
                request(json!({"op":"scope"}))["data"]
                    .as_str()
                    .unwrap()
                    .contains("pg_catalog")
            );
        }
        exercise_server_cancel(engine, &mut bridge, &tx, &rx);
        test_export(engine, &mut bridge, &tx, &rx);
        bridge.dispatch(
            &json!({"id":88,"db":engine,"op":"close"}).to_string(),
            |_| {},
        );
    }
}

// Probes must report the session's state without opening or ending one.
fn exercise_transaction(engine: &str, request: &mut impl FnMut(Value) -> Value) {
    let mut send = |action: Value| {
        let result = request(action);
        assert!(result["error"].is_null(), "{engine} returned {result}");
        result["data"].clone()
    };
    let state = json!({"op":"transaction"});
    let query = |sql: &str| json!({"op":"query","sql":sql});
    let count = query("SELECT count(*) FROM notes WHERE body = 'pending'");
    let insert = query("INSERT INTO notes (account, id, body) VALUES (9, 9, 'pending')");
    assert_eq!(send(state.clone())["state"], "none", "{engine}");
    assert_eq!(send(state.clone())["state"], "none", "{engine}");
    send(query("BEGIN"));
    send(insert.clone());
    assert_eq!(send(state.clone())["state"], "open", "{engine}");
    assert_eq!(send(state.clone())["state"], "open", "{engine}");
    let ended = send(json!({"op":"endtransaction","commit":false}));
    assert_eq!(ended["state"], "none", "{engine}");
    assert_eq!(send(count.clone())["rows"][0][0], "0", "{engine}");
    send(query("BEGIN"));
    send(insert);
    let ended = send(json!({"op":"endtransaction","commit":true}));
    assert_eq!(ended["state"], "none", "{engine}");
    assert_eq!(send(count)["rows"][0][0], "1", "{engine}");
    send(query("DELETE FROM notes WHERE account = 9"));
    if engine == "postgres" {
        send(query("BEGIN"));
        assert!(request(query("SELECT 1/0"))["error"].is_string());
        assert_eq!(request(state.clone())["data"]["state"], "failed");
        let ended = request(json!({"op":"endtransaction","commit":false}));
        assert_eq!(ended["data"]["state"], "none", "{ended}");
    } else {
        send(query("SET autocommit = 0"));
        assert_eq!(send(state.clone())["state"], "open");
        send(query("SET autocommit = 1"));
        assert_eq!(send(state.clone())["state"], "none");
        // With the lock instrument off, as on MariaDB or MySQL 5.7 by
        // default, an empty lock list must not read as no transaction.
        let instrument = "UPDATE performance_schema.setup_instruments SET enabled = '{}' WHERE name = 'wait/lock/metadata/sql/mdl'";
        send(query(&instrument.replace("{}", "NO")));
        send(query("BEGIN"));
        send(query("SELECT count(*) FROM notes"));
        assert_eq!(send(state.clone())["state"], "unknown");
        send(query("ROLLBACK"));
        send(query(&instrument.replace("{}", "YES")));
        assert_eq!(send(state)["state"], "none");
    }
}

fn exercise_details(engine: &str, request: &mut impl FnMut(Value) -> Value) {
    let mut send = |action: Value| {
        let result = request(action);
        assert!(result["error"].is_null(), "{engine} returned {result}");
        result["data"].clone()
    };
    for sql in [
        "CREATE TABLE owners (id INTEGER PRIMARY KEY)",
        "CREATE TABLE parts (id INTEGER PRIMARY KEY, owner INTEGER, sku VARCHAR(20) UNIQUE,
            qty INTEGER DEFAULT 1 NOT NULL,
            CONSTRAINT parts_owner FOREIGN KEY (owner) REFERENCES owners (id) ON DELETE CASCADE,
            CONSTRAINT parts_qty_check CHECK (qty >= 0))",
        "CREATE INDEX parts_qty ON parts (qty, sku)",
        "CREATE VIEW parts_view AS SELECT id, qty FROM parts",
    ] {
        send(json!({"op":"query","sql":sql}));
    }
    let found = send(json!({"op":"details","table":"parts"}));
    let rows = |key: &str| found[key].as_array().unwrap().clone();
    let index = rows("indexes")
        .into_iter()
        .find(|row| row[0] == "parts_qty")
        .unwrap_or_else(|| panic!("{engine} {found}"));
    assert_eq!(index, json!(["parts_qty", "no", "qty, sku"]), "{engine}");
    let kinds: Vec<_> = rows("constraints").iter().map(|r| r[1].clone()).collect();
    for kind in ["primary key", "unique", "foreign key", "check"] {
        assert!(
            kinds.contains(&json!(kind)),
            "{engine} missing {kind}: {found}"
        );
    }
    let fk = rows("constraints")
        .into_iter()
        .find(|row| row[0] == "parts_owner")
        .unwrap();
    assert!(fk[2].as_str().unwrap().contains("owners"), "{engine} {fk}");
    let ddl = found["ddl"]
        .as_str()
        .unwrap_or_else(|| panic!("{engine} {found}"));
    assert!(ddl.starts_with("CREATE TABLE"), "{engine} {ddl}");
    assert!(
        ddl.contains("parts_owner") && ddl.contains("parts_qty"),
        "{ddl}"
    );
    assert_eq!(found["reconstructed"], engine == "postgres");
    let view = send(json!({"op":"details","table":"parts_view"}));
    assert_eq!(view["indexes"], json!([]), "{engine}");
    let view_ddl = view["ddl"].as_str().unwrap();
    assert!(
        view_ddl.contains("VIEW") && view_ddl.contains("qty"),
        "{view_ddl}"
    );
    if engine == "postgres" {
        // The reconstructed DDL must run. Recreate it under another name.
        send(json!({"op":"query","sql":"CREATE SCHEMA ddl_check"}));
        let copy = ddl
            .replace("\"public\".", "ddl_check.")
            .replace("public.", "ddl_check.");
        send(json!({"op":"query","sql":copy}));
        send(json!({"op":"query","sql":"DROP SCHEMA ddl_check CASCADE"}));
    }
    for sql in [
        "DROP VIEW parts_view",
        "DROP TABLE parts",
        "DROP TABLE owners",
    ] {
        send(json!({"op":"query","sql":sql}));
    }
}

fn exercise_schemas(engine: &str, request: &mut impl FnMut(Value) -> Value) {
    let mut send = |action: Value| {
        let result = request(action);
        assert!(result["error"].is_null(), "{engine} returned {result}");
        result["data"].clone()
    };
    let query = |sql: &str| json!({"op":"query","sql":sql});
    let (home, other) = if engine == "postgres" {
        ("public", "Sales \"East\"")
    } else {
        ("strata_test", "strata other")
    };
    let quoted = if engine == "postgres" {
        "\"Sales \"\"East\"\"\""
    } else {
        "`strata other`"
    };
    let create = if engine == "postgres" {
        "SCHEMA"
    } else {
        "DATABASE"
    };
    send(query(&format!("CREATE {create} {quoted}")));
    send(query(&format!(
        "CREATE TABLE {quoted}.items (id INTEGER PRIMARY KEY)"
    )));
    let list = send(json!({"op":"schemas"}));
    assert_eq!(list["current"], home, "{engine} {list}");
    let names = list["names"].as_array().unwrap();
    assert!(
        names.contains(&json!(home)) && names.contains(&json!(other)),
        "{list}"
    );
    assert!(!names.contains(&json!("information_schema")), "{list}");
    let scope = send(json!({"op":"useschema","name":other}))["scope"].clone();
    assert!(
        scope.as_str().unwrap().contains("East") || scope == other,
        "{scope}"
    );
    assert_eq!(
        send(json!({"op":"catalog"}))["rows"],
        json!([["items", "table"]])
    );
    assert_eq!(send(json!({"op":"schemas"}))["current"], other);
    let page = send(json!({"op":"page","table":"items","offset":0}));
    assert!(page["target"].as_str().unwrap().contains("East") || engine == "mysql");
    if engine == "postgres" {
        // The rest of the previous path still resolves.
        let path = send(query("SELECT current_setting('search_path')"));
        assert!(
            path["rows"][0][0].as_str().unwrap().ends_with("public"),
            "{path}"
        );
    }
    let missing = request(json!({"op":"useschema","name":"no_such_schema"}));
    assert!(missing["error"].is_string(), "{engine} {missing}");
    let mut send = |action: Value| {
        let result = request(action);
        assert!(result["error"].is_null(), "{engine} returned {result}");
        result["data"].clone()
    };
    assert_eq!(send(json!({"op":"schemas"}))["current"], other, "{engine}");
    send(json!({"op":"useschema","name":home}));
    assert_eq!(send(json!({"op":"schemas"}))["current"], home);
    let drop = if engine == "postgres" { " CASCADE" } else { "" };
    send(query(&format!("DROP {create} {quoted}{drop}")));
}

fn exercise_columns(engine: &str, mut request: impl FnMut(Value) -> Value) {
    let preview = |change: &Value| json!({"op":"previewcolumn","table":"notes","change":change});
    let apply = |change: &Value, plan: &Value| json!({"op":"applycolumn","table":"notes","change":change,"preview":plan});
    let change = json!({"kind":"add","name":"order","type":"integer"});
    let rename = json!({"kind":"rename","from":"order","name":"memo"});
    let stale = json!({"kind":"add","name":"obsolete","type":"text"});
    let old = request(preview(&stale));
    assert!(old["data"]["sql"].is_string(), "{old}");
    let plan = request(preview(&change));
    let target = if engine == "mysql" {
        "`strata_test`.`notes`"
    } else {
        r#""public"."notes""#
    };
    assert!(plan["data"]["sql"].as_str().unwrap().contains(target));
    let added = request(apply(&change, &plan["data"]));
    assert!(added["error"].is_null(), "{added}");
    assert!(request(apply(&stale, &old["data"]))["error"].is_string());
    let plan = request(preview(&rename));
    let renamed = request(apply(&rename, &plan["data"]));
    assert!(renamed["error"].is_null(), "{renamed}");
    let page = request(json!({"op":"query","sql":"SELECT body,memo FROM notes ORDER BY account"}));
    assert_eq!(
        page["data"]["rows"],
        json!([["keep", null], ["Zoë's café", null]])
    );
    assert!(
        request(json!({"op":"previewcolumn","table":"drafts","change":change}))["error"]
            .is_string()
    );
}

fn exercise_stream(request: &mut impl FnMut(Value) -> Value) {
    let mut query = |sql: &str| request(json!({"op":"query","sql":sql}));
    let full = query("SELECT generate_series(1,1000) AS id");
    assert_eq!(full["data"]["truncated"], false);
    let capped = query("SELECT generate_series(1,20001) AS id");
    assert_eq!(capped["data"]["rows"].as_array().unwrap().len(), 1000);
    assert_eq!(capped["data"]["truncated"], true);
    let last = query(
        "SELECT generate_series(1,20001); SELECT NULL::text AS nullable, true AS flag, 1.200::numeric AS amount",
    );
    assert_eq!(
        last["data"]["columns"],
        json!(["nullable", "flag", "amount"])
    );
    assert_eq!(last["data"]["rows"], json!([[null, "t", "1.200"]]));
    assert_eq!(last["data"]["truncated"], false);
    let empty = query("SELECT generate_series(1,1001); SELECT 123 AS id WHERE false");
    assert_eq!(empty["data"]["columns"], json!(["id"]));
    assert_eq!(empty["data"]["rows"], json!([]));
    let late = query("SELECT 10/(i-10001) FROM generate_series(1,20000) AS i");
    assert!(late["error"].is_string());
    assert_eq!(query("SELECT 2")["data"]["rows"], json!([["2"]]));
    let error = query("SELECT generate_series(1,5000); SELECT 1/0");
    assert!(error["error"].is_string());
    assert!(query("BEGIN; UPDATE notes SET body='temporary' WHERE account=1")["error"].is_null());
    assert_eq!(
        query("SELECT body FROM notes WHERE account=1")["data"]["rows"],
        json!([["temporary"]])
    );
    assert!(query("ROLLBACK")["error"].is_null());
    assert_eq!(
        query("SELECT body FROM notes WHERE account=1")["data"]["rows"],
        json!([["keep"]])
    );
}

fn exercise_paging(engine: &str, request: &mut impl FnMut(Value) -> Value) {
    let mut sql = |sql: &str| {
        let result = request(json!({"op":"query","sql":sql}));
        assert!(result["error"].is_null(), "{result}");
        result["data"].clone()
    };
    sql("CREATE TABLE events (id BIGINT PRIMARY KEY, body VARCHAR(20))");
    let values = (1..=201)
        .map(|i| format!("({}, 'demo')", 9007199254740992_i64 + i * 2))
        .collect::<Vec<_>>()
        .join(",");
    sql(&format!("INSERT INTO events VALUES {values}"));
    let target = if engine == "postgres" {
        r#""public"."events""#
    } else {
        "`strata_test`.`events`"
    };
    let field = if engine == "postgres" {
        r#""body""#
    } else {
        "`body`"
    };
    let draft = sql(&format!("select t.{field} from {target} as t limit 100;"));
    assert_eq!(draft["rows"].as_array().unwrap().len(), 100);
    let page = |offset| json!({"op":"page","table":"events","offset":offset});
    let first = request(page(0))["data"].clone();
    assert_eq!(first["target"], target);
    // A projection returns all fields in catalog order, including the length
    // of an omitted varchar. No second metadata lookup is needed for keys.
    let projected =
        request(json!({"op":"query","sql":"SELECT id FROM events LIMIT 1","source":"events"}));
    assert_eq!(projected["data"]["target"], target, "{projected}");
    assert_eq!(projected["data"]["fields"], first["fields"], "{engine}");
    assert_eq!(first["fields"][0][2], "1");
    assert_eq!(first["fields"][1][2], "0");
    assert!(first["fields"][1][1].as_str().unwrap().ends_with("(20)"));
    let cursor = json!({"target":target,"column":"id","value":first["rows"][99][0]});
    let mut next = page(100);
    next["after"] = cursor;
    assert_eq!(request(next.clone())["data"], request(page(100))["data"]);
    // Removing an earlier row distinguishes a genuine seek from OFFSET.
    assert_eq!(
        request(json!({"op":"query","sql":"DELETE FROM events WHERE id=9007199254740994"}))["data"]
            ["affected"],
        1
    );
    let second = request(next.clone());
    assert_eq!(second["data"]["rows"][0][0], "9007199254741194", "{engine}");
    let mut malformed = next.clone();
    malformed["after"]["value"] = json!("42 OR 1=1");
    assert_eq!(request(malformed)["data"], request(page(100))["data"]);
    next["after"]["target"] = json!("other");
    assert_eq!(request(next)["data"], request(page(100))["data"]);
    for (table, definition) in [
        ("decimal_keys", "id DECIMAL(18,0) PRIMARY KEY, n INT"),
        ("paired_keys", "id INT, n INT, PRIMARY KEY(id,n)"),
    ] {
        for sql in [
            format!("CREATE TABLE {table} ({definition})"),
            format!("INSERT INTO {table} VALUES (1,1),(2,2)"),
        ] {
            let reply = request(json!({"op":"query","sql":sql}));
            assert!(reply["error"].is_null(), "{reply}");
        }
        let reply = request(
            json!({"op":"page","table":table,"offset":0,"after":{"target":target.replace("events",table),"column":"id","value":"1"}}),
        );
        assert_eq!(reply["data"]["rows"][0][0], "1", "{reply}");
    }
}

fn exercise_actions(engine: &str, request: &mut impl FnMut(Value) -> Value) {
    if engine == "mysql" {
        let p = request(json!({"op":"page","table":"events","offset":0}));
        let response = request(
            json!({"op":"previewrow","table":"events","change":{"kind":"insert","target":p["data"]["target"],"fields":p["data"]["fields"],"values":[["body","no key"]]}}),
        );
        assert!(
            response["error"].as_str().unwrap().contains("primary key"),
            "{response}"
        );
    }
    let mut send = |action: Value| {
        let reply = request(action);
        assert!(reply["error"].is_null(), "{engine} {reply}");
        reply["data"].clone()
    };
    let key = if engine == "postgres" {
        "SERIAL PRIMARY KEY"
    } else {
        "INT AUTO_INCREMENT PRIMARY KEY"
    };
    send(
        json!({"op":"query","sql":format!("CREATE TABLE samples (id {key}, body VARCHAR(80), qty INT)")}),
    );
    let page = json!({"op":"page","table":"samples","offset":0});
    let initial = send(page.clone());
    let change = |kind: &str, values: Value, original: Value| json!({"target":initial["target"],"fields":initial["fields"],"kind":kind,"values":values,"original":original});
    let preview = |c: &Value| json!({"op":"previewrow","table":"samples","change":c});
    let apply =
        |c: &Value, p: &Value| json!({"op":"applyrow","table":"samples","change":c,"preview":p});
    let text = "50%_O'Brien \\ café";
    let add = change("insert", json!([["body", text], ["qty", "10"]]), json!([]));
    let plan = send(preview(&add));
    assert_eq!(send(page.clone())["rows"], json!([]));
    send(apply(&add, &plan));
    let original = json!([["id", "1"], ["body", text], ["qty", "10"]]);
    let copy = change("duplicate", json!([["qty", "2"]]), original.clone());
    let plan = send(preview(&copy));
    send(apply(&copy, &plan));
    let mut filtered = page.clone();
    filtered["browse"] = json!({"target":initial["target"],"filter":{"column":"body","op":"contains","value":"%_O'Brien \\"},"sort":{"column":"qty","desc":false}});
    assert_eq!(
        send(filtered.clone())["rows"],
        json!([["2", text, "2"], ["1", text, "10"]])
    );
    filtered["browse"]["filter"]["value"] = json!("CAFÉ");
    assert_eq!(send(filtered)["rows"], json!([]));
    let remove = change("delete", json!([]), original);
    let plan = send(preview(&remove));
    send(json!({"op":"query","sql":"UPDATE samples SET qty=11 WHERE id=1"}));
    assert!(request(apply(&remove, &plan))["error"].is_string());
    assert_eq!(request(page.clone())["data"]["rows"][0][2], "11");
    let other = change(
        "delete",
        json!([]),
        json!([["id", "2"], ["body", text], ["qty", "2"]]),
    );
    let plan = request(preview(&other))["data"].clone();
    assert!(plan["sql"].is_string(), "{plan}");
    assert!(request(apply(&other, &plan))["error"].is_null());
    assert_eq!(request(page)["data"]["rows"], json!([["1", text, "11"]]));
}

fn exercise_server_cancel(
    engine: &str,
    bridge: &mut Bridge,
    tx: &mpsc::Sender<Value>,
    rx: &mpsc::Receiver<Value>,
) {
    let sleep = if engine == "postgres" {
        "select pg_sleep(8)"
    } else {
        "select 1 where sleep(8)=0"
    };
    let mut dispatch = |v: Value| {
        let out = tx.clone();
        bridge.dispatch(&v.to_string(), move |r| out.send(r).unwrap());
    };
    let read = || rx.recv_timeout(Duration::from_secs(4)).unwrap();
    dispatch(json!({"op":"query","db":engine,"id":71,"sql":sleep}));
    std::thread::sleep(Duration::from_millis(80));
    dispatch(json!({"op":"query","db":engine,"id":72,"sql":"SELECT 72"}));
    dispatch(json!({"op":"cancel","db":engine,"id":73,"requestId":72}));
    assert_eq!(read()["data"]["state"], "queued");
    dispatch(json!({"op":"cancel","db":engine,"id":74,"requestId":71}));
    let mut replies = [read(), read(), read()];
    replies.sort_by_key(|v| v["id"].as_u64());
    assert_eq!(replies[0]["cancelled"], true, "{replies:?}");
    assert_eq!(replies[1]["cancelled"], true);
    assert_eq!(replies[2]["data"]["state"], "running");
    dispatch(json!({"op":"cancel","db":engine,"id":76,"requestId":71}));
    assert_eq!(read()["data"]["state"], "idle");
    dispatch(json!({"op":"query","db":engine,"id":75,"sql":"SELECT 75"}));
    assert_eq!(read()["data"]["rows"], json!([["75"]]));
}

fn test_export(
    engine: &str,
    bridge: &mut Bridge,
    tx: &mpsc::Sender<Value>,
    rx: &mpsc::Receiver<Value>,
) {
    let out = std::path::PathBuf::from(env::var("STRATA_TEST_CA").unwrap()).with_extension("csv");
    let mut send = |action: Value, path| {
        let tx = tx.clone();
        bridge.dispatch_with_destination(&action.to_string(), path, move |v| tx.send(v).unwrap());
        rx.recv_timeout(Duration::from_secs(5)).unwrap()
    };
    let reset = if engine == "postgres" {
        "SET search_path TO public"
    } else {
        "USE strata_test"
    };
    assert!(send(json!({"id":91,"op":"query","db":engine,"sql":reset}), None)["error"].is_null());
    let target = send(
        json!({"id":92,"op":"page","db":engine,"table":"events","offset":0}),
        None,
    )["data"]["target"]
        .clone();
    let req = json!({"op":"exporttable","db":engine,"id":93,"table":"events","destination":out,"target":target,"browse":{"target":target,"filter":{"column":"body","op":"equals","value":"demo"},"sort":{"column":"id","desc":true}}});
    assert!(send(req.clone(), None)["error"].is_string());
    assert!(!out.exists());
    let reply = send(req, Some(out.clone()));
    assert_eq!(reply["data"]["rows"], 200, "{reply}");
    let text = std::fs::read_to_string(&out).unwrap();
    assert_eq!(text.lines().count(), 201);
    assert!(text.lines().nth(1).unwrap().contains("9007199254741394"));
    std::fs::remove_file(out).unwrap();
}
