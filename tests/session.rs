use querydeck::{Database, Transaction};

type TestResult = Result<(), String>;

fn notes() -> Result<Database, String> {
    let mut db = Database::connect(":memory:")?;
    db.query("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)")?;
    Ok(db)
}

fn count(db: &mut Database) -> Result<String, String> {
    let grid = db.query("SELECT count(*) FROM notes")?;
    Ok(grid.rows[0][0].clone().unwrap_or_default())
}

#[test]
fn probing_reports_and_never_changes_the_transaction() -> TestResult {
    let mut db = notes()?;
    assert_eq!(db.transaction()?, Transaction::None);
    assert_eq!(db.transaction()?, Transaction::None);
    db.query("BEGIN")?;
    assert_eq!(db.transaction()?, Transaction::Open);
    db.query("INSERT INTO notes VALUES (1, 'pending')")?;
    assert_eq!(db.transaction()?, Transaction::Open);
    Ok(())
}

#[test]
fn rollback_discards_and_commit_keeps_pending_writes() -> TestResult {
    let mut db = notes()?;
    db.query("BEGIN; INSERT INTO notes VALUES (1, 'discard')")?;
    assert_eq!(db.end_transaction(false)?, Transaction::None);
    assert_eq!(count(&mut db)?, "0");
    db.query("BEGIN; INSERT INTO notes VALUES (2, 'keep')")?;
    assert_eq!(db.end_transaction(true)?, Transaction::None);
    assert_eq!(count(&mut db)?, "1");
    Ok(())
}

#[test]
fn ending_without_a_transaction_reports_the_error() -> TestResult {
    let mut db = notes()?;
    assert!(db.end_transaction(true).is_err());
    assert_eq!(db.transaction()?, Transaction::None);
    Ok(())
}

#[test]
fn sqlite_has_no_schema_switcher() -> TestResult {
    let mut db = notes()?;
    assert!(db.schemas().is_err());
    assert!(db.use_schema("temp").is_err());
    assert_eq!(count(&mut db)?, "0");
    Ok(())
}
