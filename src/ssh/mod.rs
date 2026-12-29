//! SSH tunnels for PostgreSQL and MySQL connections.
//!
//! QueryDeck runs the operating system's OpenSSH client with a fixed,
//! audited option set instead of shipping its own SSH stack. Host keys are
//! always verified strictly: a key must already be in the user's
//! known_hosts or be pinned in the connection profile after the user
//! compared its fingerprint. QueryDeck never writes to `~/.ssh`.
pub mod askpass;
pub mod host_key;
mod tunnel;

pub use host_key::HostKey;
pub use tunnel::{Programs, Tunnel, scan_host_keys, shutdown};

use askpass::Secret;
use serde::Deserialize;
use std::path::Path;

pub const HOST_KEY_UNKNOWN: &str = "Unknown SSH host key. Compare its fingerprint with one from the server administrator before trusting it.";
pub const HOST_KEY_CHANGED: &str = "The SSH host key does not match the trusted key. QueryDeck will not connect. Confirm the new key with the server administrator, then remove the old key from the profile or known_hosts.";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Auth {
    /// Password or keyboard-interactive password prompt.
    Password,
    /// A private key file, with an optional passphrase.
    Key,
    /// Keys from the running SSH agent or the default key files.
    Agent,
}

/// What the interface sends with Open, Test and SshHostKey. Only `secret` is
/// sensitive. It is never logged or echoed back, and is stored only in the
/// system's password store when the user chose to save it.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub auth: Auth,
    #[serde(default)]
    pub key_path: Option<String>,
    #[serde(default)]
    pub host_key: Option<String>,
    #[serde(default)]
    secret: Option<String>,
}

/// A validated tunnel configuration.
pub struct Config {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub auth: Auth,
    pub key_path: Option<String>,
    pub host_key: Option<HostKey>,
    pub secret: Option<Secret>,
}

impl std::fmt::Debug for Request {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Request")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("user", &self.user)
            .field("auth", &self.auth)
            .finish_non_exhaustive()
    }
}

/// Hostnames, IPv4 and bracketed or bare IPv6 literals. A leading dash would
/// read as an ssh option, so the name must start with a letter or digit.
pub(crate) fn valid_host(host: &str) -> bool {
    if host.is_empty() || host.len() > 253 {
        return false;
    }
    let inner = host
        .strip_prefix('[')
        .and_then(|h| h.strip_suffix(']'))
        .unwrap_or(host);
    if inner.contains(':') {
        return inner.parse::<std::net::Ipv6Addr>().is_ok();
    }
    inner == host
        && inner.starts_with(|c: char| c.is_ascii_alphanumeric())
        && inner
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-' || c == '_')
}

fn valid_user(user: &str) -> bool {
    !user.is_empty()
        && user.len() <= 128
        && !user.starts_with('-')
        && !user.chars().any(|c| c.is_control() || c.is_whitespace())
}

impl Request {
    /// Where this signs in, to tell which saved login belongs to it.
    pub(crate) fn address(&self) -> String {
        let host = self.host.trim().to_ascii_lowercase();
        format!("{}@{host}:{} {:?}", self.user.trim(), self.port, self.auth)
    }

    pub(crate) fn secret(&self) -> &str {
        self.secret.as_deref().unwrap_or_default()
    }

    /// Uses a saved secret when none was entered.
    pub(crate) fn or_secret(self, saved: &str) -> Self {
        if !self.secret().is_empty() || saved.is_empty() || self.auth == Auth::Agent {
            return self;
        }
        Self {
            secret: Some(saved.to_owned()),
            ..self
        }
    }

    pub fn validate(self) -> Result<Config, String> {
        let Request {
            host,
            port,
            user,
            auth,
            key_path,
            host_key,
            secret,
        } = self;
        let host = host.trim().to_owned();
        let secret = secret.filter(|s| !s.is_empty()).map(Secret::new);
        if !valid_host(&host) {
            return Err(
                "Enter the SSH hostname or IP address without a user, protocol or port.".into(),
            );
        }
        if port == 0 {
            return Err("Enter an SSH port from 1 to 65535.".into());
        }
        if !valid_user(user.trim()) {
            return Err("Enter the SSH user.".into());
        }
        let key_path = key_path
            .map(|p| p.trim().to_owned())
            .filter(|p| !p.is_empty());
        match auth {
            Auth::Password if secret.is_none() => {
                return Err("Enter the SSH password.".into());
            }
            Auth::Key => {
                let Some(path) = key_path.as_deref() else {
                    return Err("Choose the SSH private key file.".into());
                };
                if !Path::new(path).is_absolute() || path.contains('\0') {
                    return Err("Use an absolute path to the SSH private key.".into());
                }
                if !Path::new(path).is_file() {
                    return Err("The SSH private key file does not exist.".into());
                }
            }
            Auth::Agent if secret.is_some() => {
                return Err("SSH agent sign-in does not use a password. Clear it.".into());
            }
            _ => {}
        }
        let host_key = host_key
            .as_deref()
            .map(str::trim)
            .filter(|k| !k.is_empty())
            .map(HostKey::parse)
            .transpose()?;
        Ok(Config {
            host,
            port,
            user: user.trim().to_owned(),
            key_path: if auth == Auth::Key { key_path } else { None },
            auth,
            host_key,
            secret,
        })
    }
}

/// Maps OpenSSH's error output to a message for the connection dialog.
/// Host key problems come first: they also print "verification failed".
pub(crate) fn explain(stderr: &str) -> String {
    let has = |s: &str| stderr.contains(s);
    if has("REMOTE HOST IDENTIFICATION HAS CHANGED") || has("Host key for") && has("has changed") {
        return HOST_KEY_CHANGED.into();
    }
    if has("host key is known") || has("Host key verification failed") {
        return HOST_KEY_UNKNOWN.into();
    }
    if has("Permission denied") || has("Too many authentication failures") {
        return "SSH sign-in failed. Check the SSH user and password, key or passphrase.".into();
    }
    if has("Could not resolve hostname") {
        return "Cannot find the SSH host. Check its name.".into();
    }
    // A forwarded connection failed after sign-in. Check before the generic
    // network errors, which the same line can contain.
    if has("open failed") {
        return "The SSH server could not reach the database host and port.".into();
    }
    if has("Connection refused") || has("timed out") || has("No route to host") {
        return "Cannot reach the SSH server. Check the host, port and network.".into();
    }
    if has("Bad owner or permissions") || has("UNPROTECTED PRIVATE KEY FILE") {
        return "OpenSSH refused the private key file because others can read it. Restrict its permissions.".into();
    }
    let last = stderr
        .lines()
        .map(str::trim)
        .rfind(|line| !line.is_empty() && !line.starts_with("debug"))
        .unwrap_or("ssh exited without a message");
    let last: String = last.chars().filter(|c| !c.is_control()).take(300).collect();
    format!("SSH connection failed. {last}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(auth: Auth) -> Request {
        Request {
            host: "bastion.example.invalid".into(),
            port: 22,
            user: "deploy".into(),
            auth,
            key_path: None,
            host_key: None,
            secret: None,
        }
    }

    #[test]
    fn hosts_cannot_smuggle_options_or_users() {
        for good in ["bastion", "10.0.0.5", "db-1.internal", "[::1]", "fe80::1"] {
            assert!(valid_host(good), "{good}");
        }
        for bad in [
            "-oProxyCommand=x",
            "user@bastion",
            "bastion:22",
            "ssh://bastion",
            "bas tion",
            "",
            "[bastion]",
            "bastion\n",
        ] {
            assert!(!valid_host(bad), "{bad:?}");
        }
        assert!(!valid_user("-oProxyCommand=x"));
        assert!(!valid_user("de ploy"));
    }

    #[test]
    fn password_sign_in_needs_a_password_and_agent_refuses_one() {
        let err = request(Auth::Password).validate().err().unwrap();
        assert!(err.contains("password"), "{err}");
        let mut agent = request(Auth::Agent);
        agent.secret = Some("x".into());
        assert!(agent.validate().is_err());
        assert!(request(Auth::Agent).validate().is_ok());
    }

    #[test]
    fn key_sign_in_needs_an_existing_absolute_file() {
        let mut key = request(Auth::Key);
        assert!(key.validate().is_err());
        key = request(Auth::Key);
        key.key_path = Some("id_ed25519".into());
        assert!(key.validate().err().unwrap().contains("absolute"));
        key = request(Auth::Key);
        key.key_path = Some("/nonexistent/querydeck/id_ed25519".into());
        assert!(key.validate().err().unwrap().contains("does not exist"));
    }

    #[test]
    fn pinned_host_keys_are_validated() {
        let mut pinned = request(Auth::Agent);
        pinned.host_key = Some("@cert-authority * ssh-ed25519 AAAA".into());
        assert!(pinned.validate().is_err());
        let mut good = request(Auth::Agent);
        good.host_key = Some(host_key::tests::sample("ssh-ed25519", 9));
        assert!(good.validate().unwrap().host_key.is_some());
    }

    #[test]
    fn requests_reject_unknown_fields_and_never_debug_the_secret() {
        let json = r#"{"host":"b","port":22,"user":"u","auth":"password","secret":"hunter2"}"#;
        let parsed: Request = serde_json::from_str(json).unwrap();
        assert!(!format!("{parsed:?}").contains("hunter2"));
        let extra = r#"{"host":"b","port":22,"user":"u","auth":"agent","proxyCommand":"x"}"#;
        assert!(serde_json::from_str::<Request>(extra).is_err());
    }

    #[test]
    fn openssh_errors_become_specific_messages() {
        let changed = "@@@@\n@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @\nHost key verification failed.\n";
        assert_eq!(explain(changed), HOST_KEY_CHANGED);
        let unknown = "No ED25519 host key is known for [127.0.0.1]:2222 and you have requested strict checking.\nHost key verification failed.\n";
        assert_eq!(explain(unknown), HOST_KEY_UNKNOWN);
        assert!(
            explain("deploy@bastion: Permission denied (publickey,password).")
                .contains("sign-in failed")
        );
        assert!(
            explain("ssh: connect to host b port 22: Connection refused").contains("Cannot reach")
        );
        assert!(
            explain("channel 2: open failed: connect failed: Connection refused")
                .contains("database host")
        );
        let other = explain("first\nsomething odd\u{7}\n\n");
        assert_eq!(other, "SSH connection failed. something odd");
    }
}
