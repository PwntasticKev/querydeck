//! Seek paging: a verified integer-key cursor must return exactly the rows
//! OFFSET paging returns, and every unverified cursor must fall back to OFFSET.
//! Requests below send `offset: 0` alongside a cursor, so a first row of `3`
//! (the table's first id) proves the fallback and anything else proves seek.
use querydeck::bridge::Bridge;
use serde_json::{Value, json};
use std::sync::mpsc;

fn fixture() -> impl FnMut(Value) -> Value {
    let mut bridge = Bridge::default();
    let (tx, rx) = mpsc::channel();
    move |mut action| {
        action["id"] = json!(1);
        action["db"] = json!("seek");
        let tx = tx.clone();
        bridge.dispatch(&action.to_string(), move |reply| tx.send(reply).unwrap());
        rx.recv_timeout(std::time::Duration::from_secs(3)).unwrap()
    }
}

/// 250 rows with sparse ids 3, 6, ... 750 so offsets and ids never coincide.
fn seeded(ddl: &str, table: &str) -> impl FnMut(Value) -> Value {
    let mut send = fixture();
    assert!(send(json!({"op":"open","url":":memory:"}))["error"].is_null());
    let sql = format!(
        "{ddl}; WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<250)
         INSERT INTO {table} SELECT i*3, 'row ' || i FROM n"
    );
    let reply = send(json!({"op":"query","sql":sql}));
    assert!(reply["error"].is_null(), "{reply}");
    send
}

fn page(send: &mut impl FnMut(Value) -> Value, table: &str, offset: u32, after: Value) -> Value {
    let reply = send(json!({"op":"page","table":table,"offset":offset,"after":after}));
    assert!(reply["error"].is_null(), "{reply}");
    reply["data"].clone()
}

fn cursor(target: &Value, column: &str, value: &str) -> Value {
    json!({"target":target,"column":column,"value":value})
}

fn first_id(data: &Value) -> &str {
    data["rows"][0][0].as_str().unwrap()
}

#[test]
fn seek_matches_offset_pages_and_keeps_response_shape() {
    let mut send = seeded(
        "CREATE TABLE items(id INTEGER PRIMARY KEY, body TEXT)",
        "items",
    );
    let first = page(&mut send, "items", 0, Value::Null);
    let target = first["target"].clone();
    assert_eq!(target, r#""main"."items""#);
    let mut offset = 0;
    let mut current = first;
    while current["truncated"] == true {
        offset += 100;
        let last = current["rows"][99][0].as_str().unwrap().to_owned();
        let seek = page(&mut send, "items", 0, cursor(&target, "id", &last));
        let expected = page(&mut send, "items", offset, Value::Null);
        assert_eq!(seek, expected, "page at offset {offset}");
        let keys = |v: &Value| v.as_object().unwrap().keys().cloned().collect::<Vec<_>>();
        assert_eq!(keys(&seek), keys(&expected));
        current = seek;
    }
    assert_eq!(offset, 200);
    assert_eq!(current["rows"].as_array().unwrap().len(), 50);
    assert_eq!(current["rows"][49][0], "750");
    let past_end = page(&mut send, "items", 0, cursor(&target, "id", "750"));
    assert_eq!(past_end["rows"], json!([]));
    assert_eq!(past_end["truncated"], false);
    let negative = page(&mut send, "items", 0, cursor(&target, "id", "-5"));
    assert_eq!(first_id(&negative), "3");
}

#[test]
fn missing_malformed_or_mismatched_cursors_fall_back_to_offset() {
    let mut send = seeded(
        "CREATE TABLE items(id INTEGER PRIMARY KEY, body TEXT)",
        "items",
    );
    let target = page(&mut send, "items", 0, Value::Null)["target"].clone();
    assert_eq!(
        first_id(&page(&mut send, "items", 0, cursor(&target, "id", "300"))),
        "303"
    );
    let fallbacks = [
        json!(null),
        json!("300"),
        json!(300),
        json!([target, "id", "300"]),
        json!({"target":target,"column":"id"}),
        json!({"target":target,"column":"id","value":300}),
        json!({"target":target,"column":"id","value":"300","offset":"0"}),
        cursor(&json!(r#""temp"."items""#), "id", "300"),
        cursor(&json!("items"), "id", "300"),
        cursor(&target, "ID", "300"),
        cursor(&target, "body", "300"),
        cursor(&target, "id", "0300"),
        cursor(&target, "id", "+300"),
        cursor(&target, "id", "300.0"),
        cursor(&target, "id", "300 OR 1=1"),
        cursor(&target, "id", "300) --"),
        cursor(&target, "id", ""),
        cursor(&target, "id", "-0"),
        cursor(&target, "id", "9223372036854775808"),
    ];
    for after in fallbacks {
        let data = page(&mut send, "items", 0, after.clone());
        assert_eq!(first_id(&data), "3", "{after}");
        assert_eq!(data["rows"].as_array().unwrap().len(), 100, "{after}");
    }
    // A fallback still honours the requested offset.
    let data = page(&mut send, "items", 100, cursor(&target, "id", "nope"));
    assert_eq!(first_id(&data), "303");
}

#[test]
fn keys_that_are_not_rowid_aliases_fall_back_to_offset() {
    let tables = [
        ("loose", "CREATE TABLE loose(id INT PRIMARY KEY, body TEXT)"),
        (
            "bigloose",
            "CREATE TABLE bigloose(id BIGINT PRIMARY KEY, body TEXT)",
        ),
        (
            "reversed",
            "CREATE TABLE reversed(id INTEGER PRIMARY KEY DESC, body TEXT)",
        ),
        (
            "clustered",
            "CREATE TABLE clustered(id INTEGER PRIMARY KEY, body TEXT) WITHOUT ROWID",
        ),
        (
            "pair",
            "CREATE TABLE pair(id INTEGER, body TEXT, PRIMARY KEY(id, body))",
        ),
        ("keyless", "CREATE TABLE keyless(id INTEGER, body TEXT)"),
        (
            "texty",
            "CREATE TABLE texty(id TEXT PRIMARY KEY, body TEXT)",
        ),
    ];
    for (table, ddl) in tables {
        let mut send = seeded(ddl, table);
        let target = page(&mut send, table, 0, Value::Null)["target"].clone();
        let plain = page(&mut send, table, 0, Value::Null);
        let data = page(&mut send, table, 0, cursor(&target, "id", "300"));
        assert_eq!(data, plain, "{table}");
    }
}

#[test]
fn integer_affinity_text_keys_never_skip_rows() {
    // INT PRIMARY KEY is not a rowid alias, so text keys can sort after every
    // integer. Seeking past the last integer would hide them; OFFSET must not.
    let mut send = seeded("CREATE TABLE loose(id INT PRIMARY KEY, body TEXT)", "loose");
    let reply = send(
        json!({"op":"query","sql":"INSERT INTO loose VALUES('zz','text key'),(NULL,'null key')"}),
    );
    assert!(reply["error"].is_null(), "{reply}");
    let target = page(&mut send, "loose", 0, Value::Null)["target"].clone();
    let head = page(&mut send, "loose", 0, cursor(&target, "id", "750"));
    assert_eq!(head["rows"][0][0], Value::Null);
    let tail = page(&mut send, "loose", 200, cursor(&target, "id", "750"));
    assert_eq!(tail["rows"].as_array().unwrap().len(), 52);
    assert_eq!(tail["rows"][51][0], "zz");
}

#[test]
fn views_and_temp_shadows_never_seek() {
    let mut send = seeded(
        "CREATE TABLE items(id INTEGER PRIMARY KEY, body TEXT)",
        "items",
    );
    let reply = send(json!({"op":"query","sql":
        "CREATE VIEW recent AS SELECT * FROM items;
         CREATE TEMP TABLE items(id INTEGER PRIMARY KEY, body TEXT);
         INSERT INTO temp.items VALUES(9999,'shadow')"}));
    assert!(reply["error"].is_null(), "{reply}");
    let view = page(&mut send, "recent", 0, Value::Null);
    let data = page(&mut send, "recent", 0, cursor(&view["target"], "id", "300"));
    assert_eq!(data["rows"], view["rows"]);
    // The page targets main explicitly, so the temp shadow is never read.
    let target = page(&mut send, "items", 0, Value::Null)["target"].clone();
    let seek = page(&mut send, "items", 0, cursor(&target, "id", "747"));
    assert_eq!(seek["rows"], json!([["750", "row 250"]]));
}

#[test]
fn table_names_with_quotes_seek_safely() {
    let name = r#"we"ird 'name"#;
    let ddl = r#"CREATE TABLE "we""ird 'name"(id INTEGER PRIMARY KEY, body TEXT)"#;
    let sql_name = r#""we""ird 'name""#;
    let mut send = seeded(ddl, sql_name);
    let target = page(&mut send, name, 0, Value::Null)["target"].clone();
    let seek = page(&mut send, name, 0, cursor(&target, "id", "300"));
    assert_eq!(seek, page(&mut send, name, 100, Value::Null));
}
