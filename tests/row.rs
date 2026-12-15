use querydeck::Database;
use serde_json::{Value, json};

type TestResult = Result<(), String>;

fn notes() -> Result<Database, String> {
    let mut db = Database::connect(":memory:")?;
    db.query(
        "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT, score REAL,
            len INTEGER GENERATED ALWAYS AS (length(body)) VIRTUAL);
        INSERT INTO notes (id, body, score) VALUES (1, 'keep', 1.5), (2, NULL, NULL);",
    )?;
    Ok(db)
}

fn fields(db: &mut Database, table: &str) -> Result<Value, String> {
    let sql = format!(
        "SELECT name,type,CASE WHEN pk>0 THEN '1' ELSE '0' END FROM pragma_table_xinfo('{table}','main') WHERE hidden<>1 ORDER BY cid"
    );
    Ok(json!(db.query(&sql)?.rows))
}

fn change(
    db: &mut Database,
    table: &str,
    kind: &str,
    values: Value,
    original: Value,
) -> Result<Value, String> {
    Ok(json!({
        "kind": kind,
        "target": format!("\"main\".\"{table}\""),
        "fields": fields(db, table)?,
        "values": values,
        "original": original,
    }))
}

fn preview(db: &mut Database, table: &str, change: &Value) -> Result<Value, String> {
    let change = serde_json::from_value(change.clone()).map_err(|e| e.to_string())?;
    let preview = db.preview_row(table, &change)?;
    serde_json::to_value(preview).map_err(|e| e.to_string())
}

fn apply(db: &mut Database, table: &str, change: &Value, preview: &Value) -> TestResult {
    let change = serde_json::from_value(change.clone()).map_err(|e| e.to_string())?;
    let preview = serde_json::from_value(preview.clone()).map_err(|e| e.to_string())?;
    db.apply_row(table, &change, &preview)
}

fn rows(db: &mut Database, sql: &str) -> Result<Vec<Vec<Option<String>>>, String> {
    Ok(db.query(sql)?.rows)
}

fn first_row() -> Value {
    json!([
        ["id", "1"],
        ["body", "keep"],
        ["score", "1.5"],
        ["len", "4"]
    ])
}

#[test]
fn insert_binds_values_and_preview_is_read_only() -> TestResult {
    let mut db = notes()?;
    let hostile = "x'); DROP TABLE notes; --";
    let insert = change(
        &mut db,
        "notes",
        "insert",
        json!([["body", hostile], ["score", "2.5"]]),
        json!([]),
    )?;
    let shown = preview(&mut db, "notes", &insert)?;
    assert_eq!(
        shown["sql"],
        r#"INSERT INTO "main"."notes" ("body", "score") VALUES (?, ?)"#
    );
    assert_eq!(shown["params"], json!([hostile, "2.5"]));
    assert!(shown["warning"].is_string());
    assert_eq!(rows(&mut db, "SELECT id FROM notes")?.len(), 2);
    apply(&mut db, "notes", &insert, &shown)?;
    assert_eq!(
        rows(&mut db, "SELECT body, score FROM notes WHERE id = 3")?,
        [vec![Some(hostile.to_owned()), Some("2.5".into())]]
    );
    Ok(())
}

#[test]
fn insert_with_no_values_uses_defaults() -> TestResult {
    let mut db = notes()?;
    let insert = change(&mut db, "notes", "insert", json!([]), json!([]))?;
    let shown = preview(&mut db, "notes", &insert)?;
    assert_eq!(shown["sql"], r#"INSERT INTO "main"."notes" DEFAULT VALUES"#);
    apply(&mut db, "notes", &insert, &shown)?;
    assert_eq!(rows(&mut db, "SELECT id FROM notes")?.len(), 3);
    Ok(())
}

#[test]
fn tampered_or_mismatched_previews_never_execute() -> TestResult {
    let mut db = notes()?;
    let insert = change(
        &mut db,
        "notes",
        "insert",
        json!([["body", "a"]]),
        json!([]),
    )?;
    let shown = preview(&mut db, "notes", &insert)?;
    let mut tampered = shown.clone();
    tampered["sql"] = json!("DELETE FROM notes");
    assert!(apply(&mut db, "notes", &insert, &tampered).is_err());
    let mut rebound = shown.clone();
    rebound["params"] = json!(["b"]);
    assert!(apply(&mut db, "notes", &insert, &rebound).is_err());
    let other = change(
        &mut db,
        "notes",
        "insert",
        json!([["body", "c"]]),
        json!([]),
    )?;
    assert!(apply(&mut db, "notes", &other, &shown).is_err());
    assert_eq!(rows(&mut db, "SELECT id FROM notes")?.len(), 2);
    Ok(())
}

#[test]
fn duplicate_copies_stored_values_but_not_keys_or_generated_columns() -> TestResult {
    let mut db = notes()?;
    let copy = change(&mut db, "notes", "duplicate", json!([]), first_row())?;
    let shown = preview(&mut db, "notes", &copy)?;
    let sql = shown["sql"].as_str().unwrap_or_default();
    assert!(
        sql.starts_with(
            r#"INSERT INTO "main"."notes" ("body", "score") SELECT "body", "score" FROM "main"."notes" WHERE "id" = ?"#
        ),
        "{sql}"
    );
    assert_eq!(shown["params"], json!(["1", "keep", "1.5", "4"]));
    apply(&mut db, "notes", &copy, &shown)?;
    let edited = change(
        &mut db,
        "notes",
        "duplicate",
        json!([["body", "copy"]]),
        first_row(),
    )?;
    let shown = preview(&mut db, "notes", &edited)?;
    assert_eq!(shown["params"][0], "copy");
    apply(&mut db, "notes", &edited, &shown)?;
    assert_eq!(
        rows(
            &mut db,
            "SELECT body, score, len FROM notes WHERE id > 2 ORDER BY id"
        )?,
        [
            vec![Some("keep".into()), Some("1.5".into()), Some("4".into())],
            vec![Some("copy".into()), Some("1.5".into()), Some("4".into())],
        ]
    );
    Ok(())
}

#[test]
fn delete_requires_the_full_row_to_still_match() -> TestResult {
    let mut db = notes()?;
    let delete = change(&mut db, "notes", "delete", json!([]), first_row())?;
    let shown = preview(&mut db, "notes", &delete)?;
    assert!(shown["sql"].as_str().unwrap_or_default().starts_with(
        r#"DELETE FROM "main"."notes" WHERE "id" = ? AND "body" COLLATE BINARY IS ?"#
    ));
    db.query("UPDATE notes SET body = 'changed' WHERE id = 1")?;
    assert!(apply(&mut db, "notes", &delete, &shown).is_err());
    assert_eq!(rows(&mut db, "SELECT id FROM notes")?.len(), 2);
    db.query("UPDATE notes SET body = 'keep' WHERE id = 1")?;
    apply(&mut db, "notes", &delete, &shown)?;
    assert_eq!(
        rows(&mut db, "SELECT id FROM notes")?,
        [vec![Some("2".into())]]
    );
    let nulls = json!([["id", "2"], ["body", null], ["score", null], ["len", null]]);
    let delete = change(&mut db, "notes", "delete", json!([]), nulls)?;
    let shown = preview(&mut db, "notes", &delete)?;
    apply(&mut db, "notes", &delete, &shown)?;
    assert!(rows(&mut db, "SELECT id FROM notes")?.is_empty());
    Ok(())
}

#[test]
fn schema_or_target_changes_make_previews_stale() -> TestResult {
    let mut db = notes()?;
    let insert = change(
        &mut db,
        "notes",
        "insert",
        json!([["body", "a"]]),
        json!([]),
    )?;
    let shown = preview(&mut db, "notes", &insert)?;
    let mut moved = insert.clone();
    moved["target"] = json!(r#""main"."other""#);
    assert!(preview(&mut db, "notes", &moved).is_err());
    db.query("ALTER TABLE notes ADD COLUMN extra TEXT")?;
    assert!(preview(&mut db, "notes", &insert).is_err());
    assert!(apply(&mut db, "notes", &insert, &shown).is_err());
    assert_eq!(rows(&mut db, "SELECT id FROM notes")?.len(), 2);
    Ok(())
}

#[test]
fn refuses_views_shadowing_and_keyless_tables() -> TestResult {
    let mut db = notes()?;
    db.query("CREATE TABLE loose (a TEXT); CREATE VIEW drafts AS SELECT id, body FROM notes;")?;
    let keyless = change(&mut db, "loose", "insert", json!([["a", "x"]]), json!([]))?;
    assert!(preview(&mut db, "loose", &keyless).is_err());
    let view = change(
        &mut db,
        "drafts",
        "insert",
        json!([["body", "x"]]),
        json!([]),
    )?;
    assert!(preview(&mut db, "drafts", &view).is_err());
    let insert = change(
        &mut db,
        "notes",
        "insert",
        json!([["body", "x"]]),
        json!([]),
    )?;
    let shown = preview(&mut db, "notes", &insert)?;
    db.query("CREATE TEMP TABLE notes (id INTEGER PRIMARY KEY, body TEXT)")?;
    assert!(preview(&mut db, "notes", &insert).is_err());
    assert!(apply(&mut db, "notes", &insert, &shown).is_err());
    assert_eq!(rows(&mut db, "SELECT id FROM main.notes")?.len(), 2);
    Ok(())
}

#[test]
fn refuses_malformed_changes() -> TestResult {
    let mut db = notes()?;
    let refused = |db: &mut Database, kind: &str, values: Value, original: Value| -> TestResult {
        let built = change(db, "notes", kind, values, original)?;
        match preview(db, "notes", &built) {
            Ok(shown) => Err(format!("{kind} was accepted: {shown}")),
            Err(_) => Ok(()),
        }
    };
    refused(&mut db, "insert", json!([["len", "9"]]), json!([]))?;
    refused(&mut db, "insert", json!([["missing", "9"]]), json!([]))?;
    refused(
        &mut db,
        "insert",
        json!([["body", "a"], ["body", "b"]]),
        json!([]),
    )?;
    refused(&mut db, "insert", json!([["id", null]]), json!([]))?;
    refused(&mut db, "insert", json!([["body", "a"]]), first_row())?;
    refused(&mut db, "delete", json!([["body", "a"]]), first_row())?;
    refused(&mut db, "delete", json!([]), json!([["id", "1"]]))?;
    refused(
        &mut db,
        "duplicate",
        json!([]),
        json!([["id", "1"], ["body", "keep"]]),
    )?;
    let null_key = json!([
        ["id", null],
        ["body", "keep"],
        ["score", "1.5"],
        ["len", "4"]
    ]);
    refused(&mut db, "delete", json!([]), null_key)?;
    let mut unknown = change(&mut db, "notes", "insert", json!([]), json!([]))?;
    unknown["kind"] = json!("update");
    assert!(preview(&mut db, "notes", &unknown).is_err());
    Ok(())
}

#[test]
fn refuses_keys_and_values_that_cannot_round_trip() -> TestResult {
    let mut db = notes()?;
    db.query(
        "CREATE TABLE tags (name TEXT PRIMARY KEY, n INTEGER);
        CREATE TABLE raw (k PRIMARY KEY, v);
        CREATE TABLE files (id INTEGER PRIMARY KEY, data BLOB);
        INSERT INTO raw VALUES (1, 'a');
        INSERT INTO files VALUES (1, x'0102');",
    )?;
    let missing_key = change(&mut db, "tags", "insert", json!([["n", "1"]]), json!([]))?;
    assert!(preview(&mut db, "tags", &missing_key).is_err());
    let keyed = change(&mut db, "tags", "insert", json!([["name", "a"]]), json!([]))?;
    let shown = preview(&mut db, "tags", &keyed)?;
    apply(&mut db, "tags", &keyed, &shown)?;
    let untyped = change(
        &mut db,
        "raw",
        "delete",
        json!([]),
        json!([["k", "1"], ["v", "a"]]),
    )?;
    assert!(preview(&mut db, "raw", &untyped).is_err());
    let binary = json!([["id", "1"], ["data", "[binary · 2 bytes]"]]);
    let blob = change(&mut db, "files", "delete", json!([]), binary)?;
    assert!(preview(&mut db, "files", &blob).is_err());
    assert_eq!(rows(&mut db, "SELECT id FROM files")?.len(), 1);
    Ok(())
}

#[test]
fn changing_a_default_invalidates_an_insert_preview() -> TestResult {
    let mut db = notes()?;
    db.query("CREATE TABLE prefs(id INTEGER PRIMARY KEY, label TEXT DEFAULT 'one')")?;
    let insert = change(&mut db, "prefs", "insert", json!([]), json!([]))?;
    let shown = preview(&mut db, "prefs", &insert)?;
    db.query(
        "DROP TABLE prefs; CREATE TABLE prefs(id INTEGER PRIMARY KEY, label TEXT DEFAULT 'two')",
    )?;
    assert!(apply(&mut db, "prefs", &insert, &shown).is_err());
    assert!(rows(&mut db, "SELECT * FROM prefs")?.is_empty());
    Ok(())
}

#[test]
fn descending_integer_key_is_not_an_automatic_rowid() -> TestResult {
    let mut db = notes()?;
    db.query("CREATE TABLE descending(id INTEGER PRIMARY KEY DESC, label TEXT)")?;
    let insert = change(&mut db, "descending", "insert", json!([]), json!([]))?;
    assert!(preview(&mut db, "descending", &insert).is_err());
    Ok(())
}

#[test]
fn case_only_key_changes_invalidate_a_delete() -> TestResult {
    let mut db = notes()?;
    db.query(
        "CREATE TABLE labels(k TEXT PRIMARY KEY COLLATE NOCASE); INSERT INTO labels VALUES ('a')",
    )?;
    let delete = change(&mut db, "labels", "delete", json!([]), json!([["k", "a"]]))?;
    let shown = preview(&mut db, "labels", &delete)?;
    db.query("UPDATE labels SET k='A'")?;
    assert!(apply(&mut db, "labels", &delete, &shown).is_err());
    Ok(())
}
