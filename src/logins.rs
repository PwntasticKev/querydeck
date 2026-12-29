//! Saved passwords for connections, kept in the operating system's own
//! store: Keychain on macOS and Credential Manager on Windows.
//!
//! A saved login is bound to the server it was entered for. Pointing a
//! profile at another host, port, user or SSH server leaves it unused, so a
//! password is never offered to a server the user did not type it for. The
//! page can ask for a login to be used, but never receives one.
use crate::ssh;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{Mutex, PoisonError},
};
use url::Url;

/// Development builds are signed differently, and Keychain would ask about
/// every item the installed app saved. Keep the two apart.
const SERVICE: &str = if cfg!(debug_assertions) {
    "QueryDeck development"
} else {
    "QueryDeck"
};

pub trait Vault: Send + Sync {
    fn read(&self, id: &str) -> Result<Option<String>, String>;
    fn write(&self, id: &str, value: &str) -> Result<(), String>;
    fn delete(&self, id: &str) -> Result<(), String>;
}

/// The operating system's password store.
pub struct System;

impl System {
    fn entry(id: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(SERVICE, id).map_err(|e| e.to_string())
    }
}

impl Vault for System {
    fn read(&self, id: &str) -> Result<Option<String>, String> {
        match Self::entry(id)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }
    fn write(&self, id: &str, value: &str) -> Result<(), String> {
        Self::entry(id)?
            .set_password(value)
            .map_err(|e| e.to_string())
    }
    fn delete(&self, id: &str) -> Result<(), String> {
        match Self::entry(id)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    }
}

/// Lasts as long as the process. Tests use it in place of the real store.
#[derive(Default)]
pub struct Memory(Mutex<HashMap<String, String>>);

impl Vault for Memory {
    fn read(&self, id: &str) -> Result<Option<String>, String> {
        let items = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        Ok(items.get(id).cloned())
    }
    fn write(&self, id: &str, value: &str) -> Result<(), String> {
        let mut items = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        items.insert(id.into(), value.into());
        Ok(())
    }
    fn delete(&self, id: &str) -> Result<(), String> {
        let mut items = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        items.remove(id);
        Ok(())
    }
}

/// How a request to open or test a connection uses its saved login.
#[derive(Deserialize)]
pub struct Use {
    pub id: String,
    /// True saves what was used once the connection opens, false removes
    /// what was saved, and nothing leaves it as it is.
    #[serde(default)]
    pub save: Option<bool>,
}

#[derive(Serialize, Deserialize)]
struct Login {
    target: String,
    #[serde(default)]
    password: String,
    #[serde(default)]
    ssh: String,
}

/// The server and SSH server a login belongs to. Nothing for SQLite files.
fn target(url: &str, ssh: Option<&ssh::Request>) -> Option<String> {
    let url = Url::parse(url).ok()?;
    let engine = match url.scheme() {
        "postgres" | "postgresql" => "postgresql",
        "mysql" => "mysql",
        _ => return None,
    };
    let host = url.host_str()?.to_ascii_lowercase();
    let port = url.port().unwrap_or(0);
    let server = format!("{engine}://{}@{host}:{port}", url.username());
    Some(match ssh {
        Some(ssh) => format!("{server} via {}", ssh.address()),
        None => server,
    })
}

/// Fills in whatever was left blank from the saved login.
pub fn fill(
    vault: &dyn Vault,
    id: &str,
    url: &str,
    ssh: Option<ssh::Request>,
) -> Result<(String, Option<ssh::Request>), String> {
    let unchanged = |ssh| Ok((url.to_owned(), ssh));
    let Some(target) = target(url, ssh.as_ref()) else {
        return unchanged(ssh);
    };
    let saved = vault
        .read(id)
        .map_err(|e| format!("Could not read the saved password. Enter it again. {e}"))?;
    let login = saved
        .and_then(|raw| serde_json::from_str::<Login>(&raw).ok())
        .filter(|login| login.target == target);
    let Some(login) = login else {
        return unchanged(ssh);
    };
    let mut filled = Url::parse(url).map_err(|e| e.to_string())?;
    if filled.password().is_none_or(str::is_empty) && !login.password.is_empty() {
        // Escaped the way the page escapes a typed password.
        filled
            .set_password(Some(&escape(&login.password)))
            .map_err(|()| "The saved password cannot be used for this connection.")?;
    }
    Ok((filled.into(), ssh.map(|s| s.or_secret(&login.ssh))))
}

// `set_password` leaves percent signs alone, so escape everything that is
// not plainly safe first.
pub(crate) fn escape(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'_' | b'.' => char::from(b).into(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn unescape(text: &str) -> Result<String, String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        let code = (bytes[at] == b'%')
            .then(|| text.get(at + 1..at + 3))
            .flatten()
            .and_then(|hex| u8::from_str_radix(hex, 16).ok());
        out.push(code.unwrap_or(bytes[at]));
        at += if code.is_some() { 3 } else { 1 };
    }
    String::from_utf8(out).map_err(|_| "The password is not valid text.".into())
}

/// Saves the login that just worked. Returns whether there was one to save:
/// a server that needs no password leaves nothing behind.
pub fn save(
    vault: &dyn Vault,
    id: &str,
    url: &str,
    ssh: Option<&ssh::Request>,
) -> Result<bool, String> {
    let Some(target) = target(url, ssh) else {
        return Ok(false);
    };
    let parsed = Url::parse(url).map_err(|e| e.to_string())?;
    let login = Login {
        target,
        password: unescape(parsed.password().unwrap_or_default())?,
        ssh: ssh.map(ssh::Request::secret).unwrap_or_default().to_owned(),
    };
    if login.password.is_empty() && login.ssh.is_empty() {
        vault.delete(id)?;
        return Ok(false);
    }
    let raw = serde_json::to_string(&login).map_err(|e| e.to_string())?;
    vault.write(id, &raw)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tunnel(host: &str, secret: Option<&str>) -> ssh::Request {
        serde_json::from_value(serde_json::json!({
            "host": host, "port": 22, "user": "ubuntu", "auth": "password", "secret": secret,
        }))
        .unwrap()
    }
    const URL: &str = "postgresql://demo:@db.example.org:5432/orders?sslmode=require";
    const TYPED: &str = "postgresql://demo:p%40ss%20%25w%2Ford@db.example.org:5432/orders";

    #[test]
    fn a_saved_password_is_filled_in_exactly_as_typed() {
        let vault = Memory::default();
        assert!(save(&vault, "a", TYPED, None).unwrap());
        let (url, _) = fill(&vault, "a", URL, None).unwrap();
        let url = Url::parse(&url).unwrap();
        assert_eq!(unescape(url.password().unwrap()).unwrap(), "p@ss %w/ord");
        assert_eq!(url.path(), "/orders");
        assert_eq!(url.query(), Some("sslmode=require"));
    }

    #[test]
    fn another_database_on_the_server_keeps_the_login_and_another_server_does_not() {
        let vault = Memory::default();
        save(&vault, "a", TYPED, None).unwrap();
        let password = |url: &str, ssh| {
            let (url, _) = fill(&vault, "a", url, ssh).unwrap();
            let url = Url::parse(&url).unwrap();
            url.password().unwrap_or_default().to_owned()
        };
        assert_ne!(password(&URL.replace("orders", "billing"), None), "");
        for other in [
            URL.replace("db.example.org", "evil.example.org"),
            URL.replace("5432", "5433"),
            URL.replace("demo", "admin"),
            URL.replace("postgresql", "mysql"),
        ] {
            assert_eq!(password(&other, None), "", "{other}");
        }
        assert_eq!(password(URL, Some(tunnel("bastion.example.org", None))), "");
    }

    #[test]
    fn a_typed_password_wins_and_blanks_are_filled_one_by_one() {
        let vault = Memory::default();
        let ssh = tunnel("bastion.example.org", Some("old"));
        save(&vault, "a", TYPED, Some(&ssh)).unwrap();
        let typed = URL.replace("demo:", "demo:new");
        let blank = tunnel("bastion.example.org", None);
        let (url, ssh) = fill(&vault, "a", &typed, Some(blank)).unwrap();
        assert_eq!(Url::parse(&url).unwrap().password(), Some("new"));
        assert_eq!(ssh.unwrap().secret(), "old");
    }

    #[test]
    fn nothing_is_kept_for_files_or_servers_without_a_password() {
        let vault = Memory::default();
        assert!(!save(&vault, "a", "/tmp/data.sqlite", None).unwrap());
        save(&vault, "a", TYPED, None).unwrap();
        assert!(!save(&vault, "a", URL, None).unwrap());
        assert_eq!(vault.read("a").unwrap(), None);
    }

    #[test]
    fn a_damaged_entry_is_ignored() {
        let vault = Memory::default();
        vault.write("a", "not json").unwrap();
        assert_eq!(fill(&vault, "a", URL, None).unwrap().0, URL);
    }
}
