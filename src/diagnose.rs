//! Plain-language explanations for connection failures. The driver's own text
//! always follows the explanation, so no detail is hidden.
use std::{
    io::ErrorKind,
    net::{SocketAddr, TcpStream},
    time::Duration,
};

/// Applies to connections using Apple's native TLS verifier.
pub const VALIDITY_TOO_LONG: &str = "macOS rejected the server certificate because it is valid for more than 825 days. Give the server a certificate valid for 825 days or fewer, with this host in its subject alternative names, then select the CA bundle that issued it.";
pub const HOST_MISMATCH: &str = "The server certificate does not list this host. Connect with a name from its subject alternative names, or reissue the certificate to include it, such as DNS:localhost and IP:127.0.0.1.";
pub const UNTRUSTED: &str =
    "The server certificate is not signed by a trusted CA. Select the CA bundle that issued it.";
pub const EXPIRED: &str = "The server certificate has expired or is not valid yet. Check the server clock and renew the certificate.";
pub const NO_TLS: &str = "The server does not offer TLS. Enable TLS on the server. For a server on this computer, you can turn off Require TLS instead.";

// Lowercase fragments of the messages that macOS Security, Windows SChannel,
// OpenSSL and Rustls report for each problem, checked in order.
const TLS_PATTERNS: [(&[&str], &str); 5] = [
    (
        &["validity period in the certificate exceeds"],
        VALIDITY_TOO_LONG,
    ),
    (
        &[
            "certificate not valid for name",
            "host name mismatch",
            "hostname mismatch",
            "target principal name is incorrect",
        ],
        HOST_MISMATCH,
    ),
    (
        &[
            "certificates required to validate this certificate cannot be found",
            "invalid peer certificate: unknownissuer",
            "invalid peer certificate: badsignature",
            "self-signed certificate",
            "self signed certificate",
            "unable to get local issuer",
            "issued by an authority that is not trusted",
            "certificate was not trusted",
        ],
        UNTRUSTED,
    ),
    (
        &[
            "invalid peer certificate: certificate expired",
            "invalid peer certificate: certificate not valid yet",
            "invalid peer certificate: expired",
            "invalid peer certificate: notvalidyet",
            "certificate has expired",
            "certificate is not yet valid",
            "not within its validity period",
            "certificate has expired or is not yet valid",
        ],
        EXPIRED,
    ),
    (
        &[
            "server does not support tls",
            "server does not have this capability",
        ],
        NO_TLS,
    ),
];

/// The explanation for a known TLS failure, if the text contains one.
pub fn tls_hint(detail: &str) -> Option<&'static str> {
    let lower = detail.to_ascii_lowercase();
    TLS_PATTERNS
        .iter()
        .find(|(needles, _)| needles.iter().any(|n| lower.contains(n)))
        .map(|(_, hint)| *hint)
}

/// Prefixes a known explanation to the driver's message.
pub fn explain(detail: String) -> String {
    match tls_hint(&detail) {
        Some(hint) => format!("{hint} Details: {detail}"),
        None => detail,
    }
}

/// What a plain TCP connection to one resolved address found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Probe {
    Open,
    Refused,
    TimedOut,
    Failed(String),
}

impl Probe {
    fn describe(&self) -> String {
        match self {
            Self::Open => "accepted a connection".into(),
            Self::Refused => "refused the connection".into(),
            Self::TimedOut => "did not answer".into(),
            Self::Failed(reason) => format!("failed ({reason})"),
        }
    }
}

/// Opens and immediately closes one TCP connection to each address, all at
/// once. Only used after the driver has failed, to say what each address did.
pub fn probe(addrs: &[SocketAddr], timeout: Duration) -> Vec<(SocketAddr, Probe)> {
    let check = |addr: &SocketAddr| match TcpStream::connect_timeout(addr, timeout) {
        Ok(_) => Probe::Open,
        Err(e) if e.kind() == ErrorKind::ConnectionRefused => Probe::Refused,
        Err(e) if e.kind() == ErrorKind::TimedOut => Probe::TimedOut,
        Err(e) => Probe::Failed(e.to_string()),
    };
    std::thread::scope(|scope| {
        let checks = addrs
            .iter()
            .map(|addr| scope.spawn(move || (*addr, check(addr))))
            .collect::<Vec<_>>();
        checks
            .into_iter()
            .zip(addrs)
            .map(|(handle, addr)| {
                handle
                    .join()
                    .unwrap_or_else(|_| (*addr, Probe::Failed("probe stopped".into())))
            })
            .collect()
    })
}

/// Explains that no resolved address of `host` accepted a connection.
pub fn unreachable(engine: &str, host: &str, port: u16, tried: &[(SocketAddr, Probe)]) -> String {
    let each = tried
        .iter()
        .map(|(addr, probe)| format!("{} {}", addr.ip(), probe.describe()))
        .collect::<Vec<_>>()
        .join("; ");
    format!(
        "Could not reach {engine} at {host}:{port}. {each}. Check that the server is running and listens on this address and port."
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_platform_messages_get_an_explanation() {
        let cases = [
            (
                "TlsError { The validity period in the certificate exceeds the maximum allowed. }",
                VALIDITY_TOO_LONG,
            ),
            (
                "invalid peer certificate: certificate expired: verification time",
                EXPIRED,
            ),
            (
                "invalid peer certificate: certificate not valid yet: verification time",
                EXPIRED,
            ),
            ("invalid peer certificate: UnknownIssuer", UNTRUSTED),
            ("A host name mismatch has occurred.", HOST_MISMATCH),
            ("The target principal name is incorrect.", HOST_MISMATCH),
            (
                "One or more certificates required to validate this certificate cannot be found.",
                UNTRUSTED,
            ),
            (
                "error:0A000086:SSL routines::certificate verify failed:../ssl/statem/statem_clnt.c:1889: (self-signed certificate in certificate chain)",
                UNTRUSTED,
            ),
            (
                "certificate verify failed (certificate has expired)",
                EXPIRED,
            ),
            (
                "error performing TLS handshake: server does not support TLS",
                NO_TLS,
            ),
            (
                "DriverError { Client requires secure connection but server does not have this capability }",
                NO_TLS,
            ),
        ];
        for (detail, hint) in cases {
            assert_eq!(tls_hint(detail), Some(hint), "{detail}");
        }
    }

    #[test]
    fn explanations_keep_the_driver_detail_and_leave_others_alone() {
        let detail = "The validity period in the certificate exceeds the maximum allowed.";
        let text = explain(detail.into());
        assert!(text.starts_with(VALIDITY_TOO_LONG));
        assert!(text.ends_with(detail));
        let other = "MySqlError { ERROR 1045 (28000): Access denied }";
        assert_eq!(explain(other.into()), other);
    }

    #[test]
    fn unreachable_lists_every_address_tried() {
        let tried = [
            ("[::1]:3306".parse().unwrap(), Probe::Refused),
            ("127.0.0.1:3306".parse().unwrap(), Probe::TimedOut),
        ];
        let text = unreachable("MySQL", "localhost", 3306, &tried);
        assert_eq!(
            text,
            "Could not reach MySQL at localhost:3306. ::1 refused the connection; 127.0.0.1 did not answer. Check that the server is running and listens on this address and port."
        );
    }
}
