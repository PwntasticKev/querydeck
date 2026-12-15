use querydeck::Database;

type TestResult = Result<(), String>;

fn memory() -> Result<Database, String> {
    let mut db = Database::connect(":memory:")?;
    db.query("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)")?;
    db.query("INSERT INTO notes VALUES (1, 'draft'), (2, NULL)")?;
    Ok(db)
}

fn key(id: i32) -> Vec<(String, String)> {
    vec![("id".into(), id.to_string())]
}

#[test]
fn stale_edits_and_missing_rows_preserve_current_values() -> TestResult {
    let mut db = memory()?;
    db.query("UPDATE notes SET body = 'published' WHERE id = 1")?;
    for id in [1, 3] {
        let result = db.edit("notes", key(id), "body", Some("draft".into()), None);
        assert!(result.is_err(), "expected conflict for row {id}");
    }
    let grid = db.query("SELECT body FROM notes ORDER BY id")?;
    assert_eq!(grid.columns, ["body"]);
    assert_eq!(grid.rows, [vec![Some("published".to_string())], vec![None]]);
    Ok(())
}

#[test]
fn edits_distinguish_null_empty_and_literal_null() -> TestResult {
    let mut db = memory()?;
    let values = [None, Some(String::new()), Some("NULL".into()), None];
    for pair in values.windows(2) {
        db.edit("notes", key(2), "body", pair[0].clone(), pair[1].clone())?;
        let grid = db.query("SELECT body FROM notes WHERE id = 2")?;
        assert_eq!(grid.rows, [vec![pair[1].clone()]]);
    }
    Ok(())
}

#[test]
fn composite_key_targets_only_one_row_with_quoted_identifiers() -> TestResult {
    let mut db = Database::connect(":memory:")?;
    db.query(
        r#"CREATE TABLE "order ""items" (
            "group" TEXT, "line no" INTEGER, "item""name" TEXT,
            PRIMARY KEY ("group", "line no")
        )"#,
    )?;
    db.query(
        r#"INSERT INTO "order ""items" VALUES
            ('a''s', 1, 'old'), ('a''s', 2, 'old'), ('b', 2, 'old')"#,
    )?;
    let new = Some("L'été, 京都".to_string());
    db.edit(
        "order \"items",
        vec![
            ("group".into(), "a's".into()),
            ("line no".into(), "2".into()),
        ],
        "item\"name",
        Some("old".into()),
        new.clone(),
    )?;
    let grid =
        db.query(r#"SELECT "item""name" FROM "order ""items" ORDER BY "group", "line no""#)?;
    let old = Some("old".to_string());
    assert_eq!(grid.rows, [vec![old.clone()], vec![new], vec![old]]);
    Ok(())
}

#[test]
fn independent_connections_keep_their_own_tables_and_transactions() -> TestResult {
    let mut first = memory()?;
    let mut second = memory()?;
    first.query("BEGIN")?;
    first.query("DELETE FROM notes")?;
    assert!(first.query("SELECT * FROM notes")?.rows.is_empty());
    assert_eq!(second.query("SELECT * FROM notes")?.rows.len(), 2);
    first.query("ROLLBACK")?;
    assert_eq!(first.query("SELECT * FROM notes")?.rows.len(), 2);
    Ok(())
}

#[test]
fn ambiguous_sqlite_keys_never_edit_another_row() -> TestResult {
    let mut db = Database::connect(":memory:")?;
    db.query("CREATE TABLE mixed(id PRIMARY KEY, body TEXT); INSERT INTO mixed VALUES(1,'same'),('1','same')")?;
    assert!(
        db.edit(
            "mixed",
            key(1),
            "body",
            Some("same".into()),
            Some("wrong".into())
        )
        .is_err()
    );
    assert_eq!(
        db.query("select body from mixed where body='wrong'")?
            .rows
            .len(),
        0
    );
    Ok(())
}
