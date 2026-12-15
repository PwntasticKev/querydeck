//! Server-side browse: filters are literal text matches, sorts break ties by
//! primary key, custom browses page by OFFSET, and every unsafe or stale
//! request is refused before any SQL runs.
use querydeck::bridge::Bridge;
use serde_json::{Value, json};
use std::sync::mpsc;

fn fixture() -> impl FnMut(Value) -> Value {
    let mut bridge = Bridge::default();
    let (tx, rx) = mpsc::channel();
    move |mut action| {
        action["id"] = json!(1);
        action["db"] = json!("browse");
        let tx = tx.clone();
        bridge.dispatch(&action.to_string(), move |reply| tx.send(reply).unwrap());
        rx.recv_timeout(std::time::Duration::from_secs(3)).unwrap()
    }
}

/// 250 rows, ids 3..750 step 3; `grp` cycles through five values with NULL
/// for every seventh row, so sorting by `grp` has many ties.
fn seeded() -> (impl FnMut(Value) -> Value, Value) {
    let mut send = fixture();
    assert!(send(json!({"op":"open","url":":memory:"}))["error"].is_null());
    let sql = "CREATE TABLE items(id INTEGER PRIMARY KEY, grp TEXT, body TEXT);
        WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<250)
        INSERT INTO items SELECT i*3, CASE WHEN i%7=0 THEN NULL ELSE 'g' || (i%5) END,
            'row ' || i FROM n;
        INSERT INTO items VALUES
            (1001,'x','50% off'),(1002,'x','5000 off'),(1003,'x','a_c'),
            (1004,'x','abc'),(1005,'x','O''Brien \\ path'),(1006,'x','Case');";
    let reply = send(json!({"op":"query","sql":sql}));
    assert!(reply["error"].is_null(), "{reply}");
    let target = page(&mut send, 0, Value::Null, Value::Null)["target"].clone();
    (send, target)
}

fn request(
    send: &mut impl FnMut(Value) -> Value,
    offset: u32,
    after: Value,
    browse: Value,
) -> Value {
    send(json!({"op":"page","table":"items","offset":offset,"after":after,"browse":browse}))
}

fn page(send: &mut impl FnMut(Value) -> Value, offset: u32, after: Value, browse: Value) -> Value {
    let reply = request(send, offset, after, browse);
    assert!(reply["error"].is_null(), "{reply}");
    reply["data"].clone()
}

fn filter(target: &Value, column: &str, op: &str, value: &str) -> Value {
    json!({"target":target,"filter":{"column":column,"op":op,"value":value}})
}

fn matching(
    send: &mut impl FnMut(Value) -> Value,
    target: &Value,
    column: &str,
    op: &str,
    value: &str,
) -> Vec<String> {
    ids(&page(
        send,
        0,
        Value::Null,
        filter(target, column, op, value),
    ))
}

fn ids(data: &Value) -> Vec<String> {
    data["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row[0].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn contains_is_a_literal_substring_without_wildcards() {
    let (mut send, target) = seeded();
    let mut get = |value: &str| matching(&mut send, &target, "body", "contains", value);
    assert_eq!(get("50%"), ["1001"]);
    assert_eq!(get("a_c"), ["1003"]);
    assert_eq!(get("O'Brien \\"), ["1005"]);
    assert!(get("case").is_empty());
    assert_eq!(get("%"), ["1001"]);
}

#[test]
fn equals_is_exact_text_and_null_ops_ignore_value() {
    let (mut send, target) = seeded();
    assert_eq!(matching(&mut send, &target, "id", "equals", "300"), ["300"]);
    assert_eq!(
        matching(&mut send, &target, "body", "equals", "Case"),
        ["1006"]
    );
    assert!(matching(&mut send, &target, "body", "equals", "case").is_empty());
    assert!(matching(&mut send, &target, "body", "equals", "a%c").is_empty());
    let nulls = page(
        &mut send,
        0,
        Value::Null,
        filter(&target, "grp", "null", "x"),
    );
    assert_eq!(nulls["rows"].as_array().unwrap().len(), 35);
    assert!(
        nulls["rows"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r[1].is_null())
    );
    let present = page(
        &mut send,
        200,
        Value::Null,
        filter(&target, "grp", "notnull", ""),
    );
    assert_eq!(present["rows"].as_array().unwrap().len(), 21);
    assert_eq!(present["truncated"], false);
}

#[test]
fn sorted_pages_are_deterministic_and_cover_every_row_once() {
    let (mut send, target) = seeded();
    for desc in [false, true] {
        let browse = json!({"target":target,"sort":{"column":"grp","desc":desc}});
        let mut seen = Vec::new();
        let mut offset = 0;
        loop {
            let data = page(&mut send, offset, Value::Null, browse.clone());
            assert_eq!(data, page(&mut send, offset, Value::Null, browse.clone()));
            seen.extend(data["rows"].as_array().unwrap().iter().cloned());
            if data["truncated"] == false {
                break;
            }
            offset += 100;
        }
        assert_eq!(seen.len(), 256);
        let mut unique = ids(&json!({"rows": seen.clone()}));
        unique.sort();
        unique.dedup();
        assert_eq!(unique.len(), 256, "no duplicates across pages");
        // Nulls last in both directions; ties ascend by primary key.
        assert!(seen[seen.len() - 1][1].is_null());
        assert!(!seen[0][1].is_null());
        let first = if desc { "x" } else { "g0" };
        assert_eq!(seen[0][1], first);
        let key = |r: &Value| r[0].as_str().unwrap().parse::<i64>().unwrap();
        for pair in seen.windows(2) {
            if pair[0][1] == pair[1][1] {
                assert!(key(&pair[0]) < key(&pair[1]), "{pair:?}");
            }
        }
    }
}

#[test]
fn custom_browse_ignores_cursors_and_plain_browse_keeps_seek() {
    let (mut send, target) = seeded();
    let cursor = json!({"target":target,"column":"id","value":"300"});
    let sorted = json!({"target":target,"sort":{"column":"id","desc":true}});
    let with_cursor = page(&mut send, 0, cursor.clone(), sorted.clone());
    assert_eq!(with_cursor, page(&mut send, 0, Value::Null, sorted));
    assert_eq!(ids(&with_cursor)[0], "1006");
    let filtered = filter(&target, "grp", "notnull", "");
    let filtered_page = page(&mut send, 0, cursor.clone(), filtered);
    assert_eq!(ids(&filtered_page)[0], "3");
    // A browse with no filter or sort is normal paging, seek included.
    let plain = page(&mut send, 0, cursor, json!({"target":target}));
    assert_eq!(ids(&plain)[0], "303");
    assert_eq!(plain, page(&mut send, 100, Value::Null, Value::Null));
}

#[test]
fn refuses_stale_targets_unknown_columns_and_unsafe_values() {
    let (mut send, target) = seeded();
    let refused = [
        json!({"target":"\"temp\".\"items\"","sort":{"column":"id","desc":false}}),
        json!({"target":"items"}),
        filter(&target, "missing", "equals", "1"),
        filter(&target, "ID", "equals", "1"),
        filter(&target, "id\" OR 1=1 --", "equals", "1"),
        filter(&target, "body", "equals", "a\0b"),
        filter(&target, "body", "like", "%"),
        filter(&target, "body", "contains", &"x".repeat(1001)),
        json!({"target":target,"sort":{"column":"body; drop table items","desc":false}}),
        json!({"target":target,"sort":{"column":"id","desc":false},"raw":"1=1"}),
    ];
    for browse in refused {
        let reply = request(&mut send, 0, Value::Null, browse.clone());
        assert!(reply["error"].is_string(), "{browse}: {reply}");
    }
    let count = send(json!({"op":"query","sql":"SELECT count(*) FROM items"}));
    assert_eq!(count["data"]["rows"][0][0], "256");
}

#[test]
fn quoted_column_names_filter_and_sort_safely() {
    let mut send = fixture();
    assert!(send(json!({"op":"open","url":":memory:"}))["error"].is_null());
    let reply = send(json!({"op":"query","sql":
        r#"CREATE TABLE "o'dd"(id INTEGER PRIMARY KEY, "we""ird `col" TEXT);
           INSERT INTO "o'dd" VALUES (1,'b'),(2,'a'),(3,'b')"#}));
    assert!(reply["error"].is_null(), "{reply}");
    let table = "o'dd";
    let first = send(json!({"op":"page","table":table,"offset":0}));
    let target = first["data"]["target"].clone();
    let browse = json!({"target":target,
        "filter":{"column":"we\"ird `col","op":"equals","value":"b"},
        "sort":{"column":"we\"ird `col","desc":true}});
    let reply = send(json!({"op":"page","table":table,"offset":0,"browse":browse}));
    assert!(reply["error"].is_null(), "{reply}");
    assert_eq!(reply["data"]["rows"], json!([["1", "b"], ["3", "b"]]));
}
