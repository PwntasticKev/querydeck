use querydeck::bridge::Bridge;
use serde_json::{Value, json};
use std::sync::mpsc;
fn fixture() -> impl FnMut(Value) -> Value {
    let mut bridge = Bridge::default();
    let (tx, rx) = mpsc::channel();
    move |mut action| {
        action["id"] = json!(1);
        action["db"] = json!("scratch");
        let tx = tx.clone();
        bridge.dispatch(&action.to_string(), move |reply| tx.send(reply).unwrap());
        rx.recv_timeout(std::time::Duration::from_secs(3)).unwrap()
    }
}
#[test]
fn page_preserves_schema_and_rejects_wrong_target() {
    let mut send = fixture();
    send(json!({"op":"open","url":":memory:"}));
    send(
        json!({"op":"query","sql":"create table notes(id integer primary key, body text); insert into notes values(1,'original'); create temp table notes(id integer primary key,body text);insert into temp.notes values(1,'shadow')"}),
    );
    let page = send(json!({"op":"page","table":"notes","offset":0}));
    assert_eq!(page["data"]["rows"][0][1], "original");
    assert_eq!(page["data"]["fields"][0][2], "1");
    let edit = json!({"op":"edit","table":"notes","column":"body","keys":[["id","1"]],"old":"original","value":"after","target":"other"});
    assert!(send(edit.clone())["error"].is_string());
    let mut ok = edit;
    ok["target"] = page["data"]["target"].clone();
    assert!(send(ok)["error"].is_null());
    assert_eq!(
        send(
            json!({"op":"query","sql":"select main.notes.body, temp.notes.body from main.notes,temp.notes"})
        )["data"]["rows"],
        json!([["after", "shadow"]])
    );
}
#[test]
fn sqlite_query_plan_returns_steps_and_preserves_source_rows() {
    let mut send = fixture();
    send(json!({"op":"sample"}));
    let query = json!({"op":"query","sql":"SELECT id,name FROM customers ORDER BY id"});
    let before = send(query.clone());
    assert!(!before["data"]["rows"].as_array().unwrap().is_empty());
    let plan = send(json!({
        "op":"query","sql":"EXPLAIN QUERY PLAN SELECT name FROM customers WHERE id = 1"
    }));
    assert!(plan["error"].is_null(), "{plan}");
    let grid = &plan["data"];
    assert_eq!(
        grid["columns"],
        json!(["id", "parent", "notused", "detail"])
    );
    assert!(grid["rows"][0][3].as_str().unwrap().contains("customers"));
    assert!(grid["target"].is_null());
    let invalid =
        send(json!({"op":"query","sql":"EXPLAIN QUERY PLAN SELECT * FROM missing_table"}));
    assert!(invalid["error"].is_string());
    assert_eq!(send(query)["data"]["rows"], before["data"]["rows"]);
}

#[test]
fn paging_and_bad_sql_recovery() {
    let mut send = fixture();
    send(json!({"op":"sample"}));
    assert!(send(json!({"op":"query","sql":"select from"}))["error"].is_string());
    let a = send(json!({"op":"page","table":"orders","offset":0}));
    assert_eq!(a["data"]["truncated"], true);
    assert_eq!(a["data"]["rows"].as_array().unwrap().len(), 100);
    let b = send(json!({"op":"page","table":"orders","offset":500}));
    assert_eq!(b["data"]["truncated"], false);
    assert_eq!(b["data"]["rows"].as_array().unwrap().len(), 60);
    assert_ne!(a["data"]["rows"][0], b["data"]["rows"][0]);
}
#[test]
fn reconnect_does_not_silently_create_missing_database() {
    let mut send = fixture();
    let path = std::env::temp_dir().join(format!("strata-absent-{}.db", std::process::id()));
    assert!(!path.exists());
    let reply = send(json!({"op":"open","url":path,"existing":true}));
    assert!(reply["error"].is_string());
    assert!(!path.exists());
}

#[test]
fn result_editing_requires_keys_and_an_unambiguous_source() {
    let mut send = fixture();
    send(json!({"op":"sample"}));
    let query = json!({"op":"query","sql":"select id,name from customers order by id","source":"customers"});
    let result = send(query.clone());
    assert_eq!(result["data"]["target"], r#""main"."customers""#);
    assert_eq!(result["data"]["fields"][0][2], "1");
    assert!(
        send(json!({"op":"query","sql":"select name from customers","source":"customers"}))["data"]
            ["target"]
            .is_null()
    );
    send(
        json!({"op":"query","sql":"create temp table customers(id integer primary key, name text);insert into customers values(1,'shadow')"}),
    );
    let shadow = send(query);
    assert_eq!(shadow["data"]["rows"][0][1], "shadow");
    assert!(shadow["data"]["target"].is_null());
}

#[test]
fn probe_and_reconnect_preserve_a_native_unicode_path() {
    let mut send = fixture();
    let dir = std::env::temp_dir().join(format!("sqlite files {}", std::process::id()));
    std::fs::create_dir(&dir).unwrap();
    let path = dir.join("東京.sqlite");
    let missing = send(json!({"op":"test","url":path}));
    assert!(
        missing["error"]
            .as_str()
            .unwrap()
            .contains("existing SQLite file")
    );
    assert!(!path.exists());
    assert!(send(json!({"op":"open","url":path}))["error"].is_null());
    assert!(
        send(json!({"op":"query","sql":"create table notes(id integer primary key)"}))["error"]
            .is_null()
    );
    // Replacing the worker session releases the file before reopening, even on Windows.
    assert!(send(json!({"op":"open","url":":memory:"}))["error"].is_null());
    assert!(send(json!({"op":"test","url":path}))["data"]["version"].is_string());
    assert!(send(json!({"op":"open","url":path,"existing":true}))["error"].is_null());
    assert_eq!(send(json!({"op":"catalog"}))["data"]["rows"][0][0], "notes");
    assert!(send(json!({"op":"open","url":":memory:"}))["error"].is_null());
    std::fs::remove_file(&path).unwrap();
    std::fs::remove_dir(&dir).unwrap();
}

#[test]
fn sqlite_rejects_drive_relative_paths_before_opening() {
    let mut send = fixture();
    let reply = send(json!({"op":"open","url":"C:relative.db","existing":true}));
    assert!(reply["error"].as_str().unwrap().contains("absolute"));
}
