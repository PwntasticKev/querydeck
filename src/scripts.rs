use serde_json::{Value, json};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::Path,
};
const MAX: usize = 4 * 1024 * 1024;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_script_round_trip_and_limits() {
        let folder = std::env::temp_dir().join(format!("strata-script-{}", std::process::id()));
        fs::create_dir(&folder).unwrap();
        let file = folder.join("report 京都.sql");
        let sql = "select '京都';\n";
        write(&file, "select 1;").unwrap();
        write(&file, sql).unwrap();
        assert_eq!(read(&file).unwrap(), sql);
        assert!(write(&file, &"x".repeat(MAX + 1)).is_err());
        assert_eq!(read(&file).unwrap(), sql);
        assert!(write(&folder.join("data.sqlite"), sql).is_err());
        fs::write(&file, [0xff]).unwrap();
        assert!(read(&file).is_err());
        fs::remove_dir_all(folder).unwrap();
    }
}
fn read(path: &Path) -> Result<String, String> {
    let file = File::open(path).map_err(|e| e.to_string())?;
    let mut sql = String::new();
    file.take((MAX + 1) as u64)
        .read_to_string(&mut sql)
        .map_err(|e| format!("Open a UTF-8 SQL script. {e}"))?;
    if sql.len() > MAX || sql.contains('\0') {
        return Err("Choose a text script up to 4 MiB.".into());
    }
    Ok(sql.trim_start_matches('\u{feff}').into())
}
fn write(path: &Path, sql: &str) -> Result<(), String> {
    if !path
        .extension()
        .is_some_and(|s| s.eq_ignore_ascii_case("sql"))
    {
        return Err("Use a .sql filename.".into());
    }
    if sql.len() > MAX {
        return Err("Scripts are limited to 4 MiB.".into());
    }
    let temp = path.with_extension(format!("{}.strata-tmp", std::process::id()));
    let mut file = File::create_new(&temp).map_err(|e| e.to_string())?;
    let result = file.write_all(sql.as_bytes()).and_then(|_| file.sync_all());
    // Close the write handle before replacing or deleting a file on Windows.
    drop(file);
    let result = result.and_then(|_| fs::rename(&temp, path));
    if let Err(e) = result {
        let _ = fs::remove_file(temp);
        return Err(e.to_string());
    }
    Ok(())
}
pub fn choose(msg: &Value) -> Result<Value, String> {
    let picker = rfd::FileDialog::new().add_filter("SQL scripts", &["sql"]);
    let saving = msg["op"] == "savescript";
    let path = if saving {
        picker.set_file_name("query.sql").save_file()
    } else {
        picker.pick_file()
    };
    let Some(path) = path else {
        return Ok(Value::Null);
    };
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("Query");
    if saving {
        write(&path, msg["sql"].as_str().ok_or("Missing SQL.")?)?;
        Ok(json!({"name":name}))
    } else {
        Ok(json!({"name":name,"sql":read(&path)?}))
    }
}
