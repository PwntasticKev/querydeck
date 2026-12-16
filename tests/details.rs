use querydeck::Database;
use serde_json::{Value, json};

type TestResult = Result<(), String>;

fn details(db: &mut Database, table: &str) -> Result<Value, String> {
    serde_json::to_value(db.details(table)?).map_err(|e| e.to_string())
}

#[test]
fn sqlite_lists_indexes_constraints_and_ddl() -> TestResult {
    let mut db = Database::connect(":memory:")?;
    db.query(
        r#"CREATE TABLE owners (id INTEGER PRIMARY KEY);
        CREATE TABLE "line items" (
            "order" INTEGER, line INTEGER, owner INTEGER REFERENCES owners ON DELETE CASCADE,
            sku TEXT UNIQUE, PRIMARY KEY ("order", line)
        );
        CREATE INDEX by_sku_lower ON "line items" (lower(sku), line);"#,
    )?;
    let found = details(&mut db, "line items")?;
    assert_eq!(
        found["indexes"],
        json!([
            ["sqlite_autoindex_line items_2", "yes", "order, line"],
            ["by_sku_lower", "no", "expression, line"],
            ["sqlite_autoindex_line items_1", "yes", "sku"],
        ])
    );
    assert_eq!(
        found["constraints"],
        json!([
            ["primary key", "primary key", "(order, line)"],
            [
                "foreign key 1",
                "foreign key",
                "(owner) references owners on delete cascade"
            ],
        ])
    );
    let ddl = found["ddl"].as_str().unwrap();
    assert!(ddl.starts_with("CREATE TABLE \"line items\""), "{ddl}");
    assert!(ddl.ends_with("CREATE INDEX by_sku_lower ON \"line items\" (lower(sku), line);"));
    assert_eq!(found["reconstructed"], false);
    assert!(found["ddlError"].is_null());
    Ok(())
}

#[test]
fn sqlite_views_and_keyless_tables_have_empty_lists() -> TestResult {
    let mut db = Database::connect(":memory:")?;
    db.query("CREATE TABLE plain (a TEXT); CREATE VIEW recent AS SELECT a FROM plain")?;
    let plain = details(&mut db, "plain")?;
    assert_eq!(plain["indexes"], json!([]));
    assert_eq!(plain["constraints"], json!([]));
    assert_eq!(
        details(&mut db, "recent")?["ddl"],
        "CREATE VIEW recent AS SELECT a FROM plain;"
    );
    let missing = details(&mut db, "missing")?;
    assert!(missing["ddl"].is_null());
    assert!(missing["ddlError"].is_string());
    Ok(())
}

#[test]
fn sqlite_names_with_quotes_are_literals() -> TestResult {
    let mut db = Database::connect(":memory:")?;
    db.query(r#"CREATE TABLE "it's" (id INTEGER PRIMARY KEY)"#)?;
    let found = details(&mut db, "it's")?;
    assert_eq!(found["constraints"][0][2], "(id)");
    assert!(details(&mut db, "x') UNION SELECT 1 --").is_ok());
    Ok(())
}
