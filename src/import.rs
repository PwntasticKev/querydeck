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

// Reached another way it can be another server, and its passwords are.
const SAME_SSH: [&str; 4] = ["host", "port", "user", "auth"];

fn ssh_field<'a>(ssh: Option<&'a Value>, key: &str) -> Option<&'a Value> {
    ssh.filter(|ssh| !ssh.is_null())?.get(key)
}

/// The saved connection to the same database, so importing twice, or adding
/// a password to an existing connection, never makes a duplicate.
fn existing<'a>(profile: &Map<String, Value>, known: &'a [Value]) -> Option<&'a Value> {
    known.iter().find(|saved| {
        SAME.iter().all(|key| profile.get(*key) == saved.get(*key))
            && profile.get("path") == saved.get("path")
            && SAME_SSH
                .iter()
                .all(|key| ssh_field(profile.get("ssh"), key) == ssh_field(saved.get("ssh"), key))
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

/// A connection that passed every check, and the login to save for it.
struct Ready {
    profile: Value,
    login: Option<(String, String, Option<ssh::Request>)>,
}

/// Returns the connections to add or update, without passwords. The file is
/// deleted once every password is saved. If anything fails it is kept, and
/// the password store is put back as it was.
pub fn take(path: &Path, known: &[Value], vault: &dyn Vault) -> Result<Vec<Value>, String> {
    let Some(import) = read(path)? else {
        return Ok(Vec::new());
    };
    let ready = import
        .connections
        .into_iter()
        .map(|connection| check(connection, known))
        .collect::<Result<Vec<_>, String>>()?;
    let mut before = Vec::new();
    let stored = ready
        .into_iter()
        .map(|ready| store(ready, vault, &mut before))
        .collect::<Result<Vec<_>, String>>()
        .and_then(|added| {
            fs::remove_file(path).map_err(|e| format!("Could not delete the import file. {e}"))?;
            Ok(added)
        });
    if stored.is_err() {
        for (id, login) in before.into_iter().rev() {
            // The first failure is the one worth reporting.
            let _ = match login {
                Some(login) => vault.write(&id, &login),
                None => vault.delete(&id),
            };
        }
    }
    stored
}

/// The page drops profiles it cannot use, so refuse them here instead.
fn complete(profile: &Value) -> bool {
    let filled = |key: &str| {
        profile[key]
            .as_str()
            .is_some_and(|text| !text.trim().is_empty())
    };
    let port = || {
        profile["port"]
            .as_u64()
            .is_some_and(|port| (1..=65535).contains(&port))
    };
    filled("name")
        && match profile["engine"].as_str() {
            Some("SQLite") => filled("path"),
            Some("PostgreSQL" | "MySQL") => {
                ["host", "user", "database"].into_iter().all(filled) && port()
            }
            _ => false,
        }
}

fn check(connection: Connection, known: &[Value]) -> Result<Ready, String> {
    let Connection {
        password,
        ssh_password,
        profile,
    } = connection;
    let profile = match existing(&profile, known) {
        // The saved details win. Only the login is new.
        Some(saved) => saved.clone(),
        None => {
            let id = Value::String(new_id()?);
            Value::Object(profile.into_iter().chain([("id".into(), id)]).collect())
        }
    };
    if !complete(&profile) {
        return Err("A connection in the import file is missing its name, type or server details. Nothing was imported.".into());
    }
    let ssh = tunnel(&profile, &ssh_password)?;
    if password.is_empty() && ssh_password.is_empty() {
        return Ok(Ready {
            profile,
            login: None,
        });
    }
    let url = server_url(&profile, &password)
        .ok_or("A connection in the import file has a password but no server.")?;
    let id = profile["id"].as_str().unwrap_or_default().to_owned();
    Ok(Ready {
        profile,
        login: Some((id, url, ssh)),
    })
}

fn store(
    ready: Ready,
    vault: &dyn Vault,
    before: &mut Vec<(String, Option<String>)>,
) -> Result<Value, String> {
    let Ready { mut profile, login } = ready;
    let Some((id, url, ssh)) = login else {
        return Ok(profile);
    };
    let failed = |e| format!("Could not save an imported password. {e}");
    before.push((id.clone(), vault.read(&id).map_err(failed)?));
    // A password the file leaves out keeps its saved value.
    let (url, ssh) = logins::fill(vault, &id, &url, ssh)?;
    let saved = logins::save(vault, &id, &url, ssh.as_ref()).map_err(failed)?;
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

    fn through(host: &str) -> Value {
        json!({"host":host,"port":22,"user":"ubuntu","auth":"password"})
    }

    #[test]
    fn the_same_address_through_another_ssh_server_is_another_connection() {
        let vault = Memory::default();
        let mut known = server("My orders");
        known.as_object_mut().unwrap().remove("password");
        known["id"] = json!("db-1");
        known["ssh"] = through("a.example.org");
        let mut other = server("Orders");
        other["ssh"] = through("b.example.org");
        other["sshPassword"] = json!("hunter2");
        let file = file("tunnel", json!([other]));
        let added = take(&file.0, &[known], &vault).unwrap();
        assert_ne!(added[0]["id"], "db-1");
        assert!(vault.read("db-1").unwrap().is_none());
    }

    #[test]
    fn a_password_the_file_leaves_out_keeps_its_saved_value() {
        let vault = Memory::default();
        let mut known = server("Orders");
        known.as_object_mut().unwrap().remove("password");
        known["ssh"] = through("a.example.org");
        let mut update = known.clone();
        known["id"] = json!("db-1");
        update["sshPassword"] = json!("tunnel-new");
        let url = "postgresql://demo:typed@db.example.org:5432/orders";
        let ssh = tunnel(&known, "tunnel-old").unwrap();
        logins::save(&vault, "db-1", url, ssh.as_ref()).unwrap();
        let file = file("partial", json!([update]));
        take(&file.0, &[known], &vault).unwrap();
        let raw = vault.read("db-1").unwrap().unwrap();
        assert!(raw.contains("typed") && raw.contains("tunnel-new"));
    }

    #[test]
    fn one_unusable_connection_leaves_everything_as_it_was() {
        let vault = Memory::default();
        let mut known = server("Orders");
        known["id"] = json!("db-1");
        let mut nameless = server("");
        nameless["host"] = json!("other.example.org");
        let file = file("nameless", json!([server("Orders"), nameless]));
        assert!(take(&file.0, &[known], &vault).is_err());
        assert!(file.0.exists());
        assert!(vault.read("db-1").unwrap().is_none());
    }

    /// Refuses every password after the first.
    #[derive(Default)]
    struct Full(Memory, std::sync::Mutex<Vec<String>>);
    impl Vault for Full {
        fn read(&self, id: &str) -> Result<Option<String>, String> {
            self.0.read(id)
        }
        fn write(&self, id: &str, value: &str) -> Result<(), String> {
            let mut ids = self.1.lock().unwrap();
            if !ids.is_empty() {
                return Err("full".into());
            }
            ids.push(id.into());
            self.0.write(id, value)
        }
        fn delete(&self, id: &str) -> Result<(), String> {
            self.0.delete(id)
        }
    }

    #[test]
    fn a_store_that_refuses_halfway_is_put_back() {
        let vault = Full::default();
        let mut second = server("Billing");
        second["database"] = json!("billing");
        let file = file("full", json!([server("Orders"), second]));
        assert!(take(&file.0, &[], &vault).is_err());
        assert!(file.0.exists());
        let id = vault.1.lock().unwrap()[0].clone();
        assert!(vault.read(&id).unwrap().is_none());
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
