//! SSH host keys as they appear in known_hosts and ssh-keyscan output.
//! Every key is parsed from untrusted text, so only a bare `type base64` pair
//! with a matching wire-format type is accepted. Markers such as
//! `@cert-authority`, host patterns and options never reach a known_hosts file.
use base64::Engine;
use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD};
use serde::Serialize;
use sha2::{Digest, Sha256};

const MAX_KEY_TEXT: usize = 8192;
const INVALID: &str = "The SSH host key is not a valid public key.";

/// Strongest first. RSA blobs always carry the `ssh-rsa` type, whichever
/// signature algorithm the server negotiates.
const TYPES: [&str; 7] = [
    "ssh-ed25519",
    "sk-ssh-ed25519@openssh.com",
    "ecdsa-sha2-nistp521",
    "ecdsa-sha2-nistp384",
    "ecdsa-sha2-nistp256",
    "sk-ecdsa-sha2-nistp256@openssh.com",
    "ssh-rsa",
];

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct HostKey {
    #[serde(rename = "type")]
    pub kind: String,
    pub key: String,
    pub fingerprint: String,
}

impl HostKey {
    /// Parses `type base64` and nothing else.
    pub fn parse(text: &str) -> Result<Self, String> {
        if text.len() > MAX_KEY_TEXT {
            return Err(INVALID.into());
        }
        let mut parts = text.split_ascii_whitespace();
        let (Some(kind), Some(encoded), None) = (parts.next(), parts.next(), parts.next()) else {
            return Err(INVALID.into());
        };
        if !TYPES.contains(&kind) {
            return Err("This SSH host key type is not supported.".into());
        }
        let blob = STANDARD.decode(encoded).map_err(|_| INVALID)?;
        if wire_type(&blob) != Some(kind.as_bytes()) {
            return Err(INVALID.into());
        }
        Ok(Self {
            kind: kind.into(),
            // Re-encode so the stored text is canonical.
            key: STANDARD.encode(&blob),
            fingerprint: format!("SHA256:{}", STANDARD_NO_PAD.encode(Sha256::digest(&blob))),
        })
    }

    /// The key in the form a profile stores and sends back.
    pub fn text(&self) -> String {
        format!("{} {}", self.kind, self.key)
    }

    /// One known_hosts entry for exactly this host and port, in the form
    /// OpenSSH itself writes.
    pub fn known_hosts_line(&self, host: &str, port: u16) -> String {
        let host = host.trim_start_matches('[').trim_end_matches(']');
        let name = if port == 22 {
            host.to_owned()
        } else {
            format!("[{host}]:{port}")
        };
        format!("{name} {}\n", self.text())
    }

    /// The signature algorithms that prove possession of this key.
    pub fn algorithms(&self) -> &str {
        match self.kind.as_str() {
            "ssh-rsa" => "rsa-sha2-512,rsa-sha2-256",
            other => other,
        }
    }

    fn rank(&self) -> usize {
        TYPES
            .iter()
            .position(|t| *t == self.kind)
            .unwrap_or(TYPES.len())
    }
}

// The first field of a public key blob is a length-prefixed type name.
fn wire_type(blob: &[u8]) -> Option<&[u8]> {
    let len = u32::from_be_bytes(blob.get(..4)?.try_into().ok()?) as usize;
    let name = blob.get(4..4usize.checked_add(len)?)?;
    // A type name alone is not a key.
    (blob.len() > 4 + len).then_some(name)
}

/// Reads ssh-keyscan's standard output. Comment lines, unsupported types and
/// malformed lines are skipped. Keys come back strongest first, one per type.
pub fn parse_scan(output: &str) -> Vec<HostKey> {
    let mut keys: Vec<HostKey> = output
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .filter_map(|line| {
            let (_host, rest) = line.split_once(char::is_whitespace)?;
            HostKey::parse(rest.trim()).ok()
        })
        .collect();
    keys.sort_by_key(HostKey::rank);
    keys.dedup_by(|a, b| a.kind == b.kind);
    keys
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A syntactically valid ed25519 public key blob. Not a real host key.
    pub fn sample(kind: &str, fill: u8) -> String {
        let mut blob = Vec::new();
        blob.extend_from_slice(&(kind.len() as u32).to_be_bytes());
        blob.extend_from_slice(kind.as_bytes());
        blob.extend_from_slice(&32u32.to_be_bytes());
        blob.extend_from_slice(&[fill; 32]);
        format!("{kind} {}", STANDARD.encode(blob))
    }

    #[test]
    fn fingerprint_matches_openssh_format() {
        let key = HostKey::parse(&sample("ssh-ed25519", 7)).unwrap();
        assert!(key.fingerprint.starts_with("SHA256:"));
        assert!(!key.fingerprint.ends_with('='));
        // 32 digest bytes encode to 43 unpadded base64 characters.
        assert_eq!(key.fingerprint.len(), "SHA256:".len() + 43);
        assert_eq!(HostKey::parse(&key.text()).unwrap(), key);
    }

    #[test]
    fn rejects_markers_options_and_extra_entries() {
        let good = sample("ssh-ed25519", 1);
        for bad in [
            format!("@cert-authority * {good}"),
            format!("{good}\nevil.example {good}"),
            format!("{good} comment"),
            "ssh-ed25519".into(),
            "ssh-ed25519 not*base64".into(),
            "ssh-dss AAAAB3NzaC1kc3M=".into(),
            String::new(),
        ] {
            assert!(HostKey::parse(&bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn declared_type_must_match_the_blob() {
        let ed = sample("ssh-ed25519", 1);
        let blob = ed.split_once(' ').unwrap().1;
        assert!(HostKey::parse(&format!("ssh-rsa {blob}")).is_err());
        // A blob holding only its type name is not a key.
        let bare = STANDARD.encode([&11u32.to_be_bytes()[..], b"ssh-ed25519"].concat());
        assert!(HostKey::parse(&format!("ssh-ed25519 {bare}")).is_err());
    }

    #[test]
    fn known_hosts_line_uses_openssh_host_syntax() {
        let key = HostKey::parse(&sample("ssh-ed25519", 2)).unwrap();
        let text = key.text();
        assert_eq!(
            key.known_hosts_line("bastion.example", 22),
            format!("bastion.example {text}\n")
        );
        assert_eq!(
            key.known_hosts_line("bastion.example", 2222),
            format!("[bastion.example]:2222 {text}\n")
        );
        assert_eq!(
            key.known_hosts_line("[::1]", 2222),
            format!("[::1]:2222 {text}\n")
        );
        assert_eq!(key.known_hosts_line("::1", 22), format!("::1 {text}\n"));
    }

    #[test]
    fn scan_output_is_filtered_and_ranked() {
        let rsa = sample("ssh-rsa", 3);
        let ed = sample("ssh-ed25519", 4);
        let output = format!(
            "# bastion:22 SSH-2.0-OpenSSH\n[bastion]:2222 {rsa}\n\nbastion garbage\nbastion {ed}\nbastion {ed}\n"
        );
        let keys = parse_scan(&output);
        assert_eq!(
            keys.iter().map(|k| k.kind.as_str()).collect::<Vec<_>>(),
            ["ssh-ed25519", "ssh-rsa"]
        );
    }
}
