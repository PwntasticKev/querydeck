//! Adds connections from a file, so a script can set up many at once.
//!
//! The page asks for it at launch. Passwords in the file go straight into
//! the system's password store and the file is deleted, so they are never
//! handed to the page or left behind on disk.
use crate::{
    logins::{self, Vault},
    ssh,
};
use serde::Deserialize;
use serde_json::{Map, Value};
use std::{fs, path::Path};

pub const FILE: &str = "import.json";
const MAX_BYTES: u64 = 1024 * 1024;

#[derive(Deserialize)]
struct Import {
    connections: Vec<Connection>,
}

/// A connection as the page stores it, plus the passwords it never stores.
#[derive(Deserialize)]
struct Connection {
    #[serde(default)]
    password: String,
    #[serde(default, rename = "sshPassword")]
    ssh_password: String,
    #[serde(flatten)]
    profile: Map<String, Value>,
}

const SAME: [&str; 5] = ["engine", "host", "port", "user", "database"];

/// The saved connection to the same database, so importing twice, or adding
/// a password to an existing connection, never makes a duplicate.
fn existing<'a>(profile: &Map<String, Value>, known: &'a [Value]) -> Option<&'a Value> {
    known.iter().find(|saved| {
        SAME.iter().all(|key| profile.get(*key) == saved.get(*key))
            && profile.get("path") == saved.get("path")
    })
}

fn new_id() -> Result<String, String> {
    let mut bytes = [0u8; 12];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    Ok(format!("db-{hex}"))
}

fn server_url(profile: &Value, password: &str) -> Option<String> {
    let text = |key: &str| profile[key].as_str();
    let scheme = match text("engine")? {
        "MySQL" => "mysql",
        "PostgreSQL" => "postgresql",
        _ => return None,
    };
    let host = text("host")?;
    let bare_ipv6 = host.contains(':') && !host.starts_with('[');
    let host = if bare_ipv6 {
        format!("[{host}]")
    } else {
        host.to_owned()
    };
    let port = profile["port"].as_u64()?;
    Some(format!(
        "{scheme}://{}:{}@{host}:{port}/",
        logins::escape(text("user")?),
        logins::escape(password)
    ))
}

fn tunnel(profile: &Value, password: &str) -> Result<Option<ssh::Request>, String> {
    let Some(ssh) = profile["ssh"].as_object() else {
        return Ok(None);
    };
    let request = serde_json::from_value::<ssh::Request>(Value::Object(ssh.clone()))
        .map_err(|e| format!("An SSH server in the import file is not valid. {e}"))?;
    Ok(Some(request.or_secret(password)))
}

#[cfg(unix)]
fn private(meta: &fs::Metadata) -> bool {
    use std::os::unix::fs::PermissionsExt;
    meta.permissions().mode() & 0o077 == 0
}
#[cfg(not(unix))]
fn private(_: &fs::Metadata) -> bool {
    true
}

fn read(path: &Path) -> Result<Option<Import>, String> {
    let meta = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("Could not read the import file. {e}")),
    };
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return Err("The import file is not a file QueryDeck can read.".into());
    }
    if !private(&meta) {
        return Err("Other users can read the import file. Limit it to your account with chmod 600, then reopen QueryDeck.".into());
    }
    let raw = fs::read_to_string(path).map_err(|e| e.to_string())?;
    // The parser's message can quote the file, and the file holds passwords.
    let import = serde_json::from_str(&raw)
        .map_err(|e| format!("The import file is not valid at line {}.", e.line()))?;
    Ok(Some(import))
}

/// Returns the connections to add or update, without passwords. The file is
/// deleted once every password is saved, and kept if anything fails.
pub fn take(path: &Path, known: &[Value], vault: &dyn Vault) -> Result<Vec<Value>, String> {
    let Some(import) = read(path)? else {
        return Ok(Vec::new());
    };
    let added = import
        .connections
        .into_iter()
        .map(|connection| add(connection, known, vault))
        .collect::<Result<Vec<_>, String>>()?;
    fs::remove_file(path).map_err(|e| format!("Could not delete the import file. {e}"))?;
    Ok(added)
}

fn add(connection: Connection, known: &[Value], vault: &dyn Vault) -> Result<Value, String> {
    let Connection {
        password,
        ssh_password,
        profile,
    } = connection;
    let mut profile = match existing(&profile, known) {
        // The saved details win. Only the login is new.
        Some(saved) => saved.clone(),
        None => {
            let id = Value::String(new_id()?);
            Value::Object(profile.into_iter().chain([("id".into(), id)]).collect())
        }
    };
    if password.is_empty() && ssh_password.is_empty() {
        return Ok(profile);
    }
    let url = server_url(&profile, &password)
        .ok_or("A connection in the import file has a password but no server.")?;
    let ssh = tunnel(&profile, &ssh_password)?;
    let id = profile["id"].as_str().unwrap_or_default().to_owned();
    let saved = logins::save(vault, &id, &url, ssh.as_ref())
        .map_err(|e| format!("Could not save an imported password. {e}"))?;
    profile["savedLogin"] = Value::Bool(saved);
    Ok(profile)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::logins::Memory;
    use serde_json::json;

    struct File(std::path::PathBuf);
    impl File {
        fn new(name: &str, contents: &str) -> Self {
            let name = format!("querydeck-import-{name}-{}.json", std::process::id());
            let path = std::env::temp_dir().join(name);
            fs::write(&path, contents).unwrap();
            Self::mode(&path, 0o600);
            Self(path)
        }
        #[cfg(unix)]
        fn mode(path: &Path, mode: u32) {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
        }
        #[cfg(not(unix))]
        fn mode(_: &Path, _: u32) {}
    }
    impl Drop for File {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.0);
        }
    }
    fn server(name: &str) -> Value {
        json!({"name":name,"engine":"PostgreSQL","host":"db.example.org","port":5432,
            "user":"demo","database":"orders","password":"p@ss/%"})
    }
    fn file(name: &str, connections: Value) -> File {
        File::new(name, &json!({ "connections": connections }).to_string())
    }

    #[test]
    fn passwords_go_to_the_vault_and_the_file_is_deleted() {
        let vault = Memory::default();
        let file = file("adds", json!([server("Orders")]));
        let added = take(&file.0, &[], &vault).unwrap();
        assert!(!file.0.exists());
        assert_eq!(added.len(), 1);
        assert_eq!(added[0]["name"], "Orders");
        assert_eq!(added[0]["savedLogin"], true);
        assert!(!json!(added).to_string().contains("p@ss"));
        // The page's own address for the profile finds the login.
        let url = "postgresql://demo:@db.example.org:5432/orders?sslmode=require";
        let id = added[0]["id"].as_str().unwrap();
        let (url, _) = logins::fill(&vault, id, url, None).unwrap();
        assert!(url.contains("demo:p%40ss%2F%25@"), "{url}");
        assert_eq!(take(&file.0, &[], &vault).unwrap().len(), 0);
    }

    #[test]
    fn a_connection_already_saved_only_gains_its_login() {
        let vault = Memory::default();
        let mut known = server("My orders");
        known.as_object_mut().unwrap().remove("password");
        known["id"] = json!("db-1");
        let file = file("known", json!([server("Orders")]));
        let added = take(&file.0, &[known], &vault).unwrap();
        assert_eq!(added[0]["id"], "db-1");
        assert_eq!(added[0]["name"], "My orders");
        assert!(vault.read("db-1").unwrap().is_some());
    }

    #[test]
    fn a_damaged_file_is_kept_and_never_quoted() {
        let file = File::new("damaged", "{\"connections\":[{\"password\":\"hunter2\"");
        let error = take(&file.0, &[], &Memory::default()).unwrap_err();
        assert!(!error.contains("hunter2"), "{error}");
        assert!(file.0.exists());
    }

    #[cfg(unix)]
    #[test]
    fn a_file_others_can_read_is_refused() {
        let file = file("open", json!([server("Orders")]));
        File::mode(&file.0, 0o644);
        assert!(take(&file.0, &[], &Memory::default()).is_err());
        assert!(file.0.exists());
    }
}
