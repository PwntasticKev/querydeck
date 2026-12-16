//! Opens a MySQL session on whichever resolved address of the host listens.
//!
//! The mysql driver stops at the first resolved address when it fails, so
//! `localhost` (resolved as ::1 first on macOS) is refused by a server bound
//! only to 127.0.0.1. With a bind address the driver instead tries every
//! address of that family, so each family is tried in resolution order. The
//! TLS host name stays the one the user entered.
use crate::diagnose;
use crate::remote_cancel::MysqlSession;
use mysql::{DriverError, Error, OptsBuilder};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs};
use std::time::Duration;

const PROBE_TIMEOUT: Duration = Duration::from_secs(2);
const MIN_ATTEMPT: Duration = Duration::from_secs(3);

pub fn resolve(host: &str, port: u16) -> Result<Vec<SocketAddr>, String> {
    let host = host.trim_matches(['[', ']']);
    let addrs = (host, port)
        .to_socket_addrs()
        .map_err(|e| format!("Cannot resolve the host {host}. {e}"))?
        .collect::<Vec<_>>();
    if addrs.is_empty() {
        return Err(format!("The host {host} has no addresses."));
    }
    Ok(addrs)
}

/// One unspecified bind address per address family, in resolution order.
pub fn families(addrs: &[SocketAddr]) -> Vec<SocketAddr> {
    let mut out: Vec<SocketAddr> = Vec::new();
    for addr in addrs {
        let any = match addr.ip() {
            IpAddr::V4(_) => IpAddr::V4(Ipv4Addr::UNSPECIFIED),
            IpAddr::V6(_) => IpAddr::V6(Ipv6Addr::UNSPECIFIED),
        };
        let bind = SocketAddr::new(any, 0);
        if !out.contains(&bind) {
            out.push(bind);
        }
    }
    out
}

// TCP-level failures, before any MySQL packet. Another address may work.
// Anything later already reached a server, so it is reported as is.
fn retryable(error: &Error) -> bool {
    matches!(
        error,
        Error::DriverError(DriverError::ConnectTimeout | DriverError::CouldNotConnect(_))
    )
}

/// Splits one connect budget across the addresses, so many silent addresses
/// cannot multiply the wait. Each still gets at least `MIN_ATTEMPT`.
fn per_address(budget: Duration, count: usize) -> Duration {
    (budget / count.max(1) as u32).max(MIN_ATTEMPT)
}

/// Plain-text logins stay on this computer: every address must be loopback,
/// even when the name looks local.
fn all_loopback(addrs: &[SocketAddr]) -> bool {
    addrs.iter().all(|a| a.ip().is_loopback())
}

pub fn connect(
    builder: OptsBuilder,
    host: &str,
    port: u16,
    plaintext: bool,
    budget: Duration,
) -> Result<MysqlSession, String> {
    let addrs = resolve(host, port)?;
    if plaintext && !all_loopback(&addrs) {
        return Err(crate::server::LOCAL_ONLY.into());
    }
    let timeout = per_address(budget, addrs.len());
    for bind in families(&addrs) {
        let opts = builder
            .clone()
            .bind_address(Some(bind))
            .tcp_connect_timeout(Some(timeout));
        match MysqlSession::try_connect(opts) {
            Ok(session) => return Ok(session),
            Err(e) if retryable(&e) => continue,
            Err(e) => return Err(diagnose::explain(e.to_string())),
        }
    }
    let tried = diagnose::probe(&addrs, PROBE_TIMEOUT);
    Err(diagnose::unreachable("MySQL", host, port, &tried))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn families_follow_resolution_order_once_each() {
        let addrs: Vec<SocketAddr> = ["[::1]:3306", "127.0.0.1:3306", "10.0.0.2:3306"]
            .iter()
            .map(|a| a.parse().unwrap())
            .collect();
        assert_eq!(
            families(&addrs),
            [
                "[::]:0".parse::<SocketAddr>().unwrap(),
                "0.0.0.0:0".parse().unwrap()
            ]
        );
        assert_eq!(families(&addrs[1..]), ["0.0.0.0:0".parse().unwrap()]);
    }

    #[test]
    fn bracketed_ipv6_literals_resolve() {
        assert_eq!(
            resolve("[::1]", 3306).unwrap(),
            ["[::1]:3306".parse().unwrap()]
        );
    }

    #[test]
    fn only_tcp_failures_move_on_to_another_address() {
        let refused = (
            "localhost:3306".into(),
            "refused".into(),
            std::io::ErrorKind::ConnectionRefused,
        );
        assert!(retryable(&Error::DriverError(
            DriverError::CouldNotConnect(Some(refused))
        )));
        assert!(retryable(&Error::DriverError(DriverError::ConnectTimeout)));
        // An I/O error comes after TCP connected: the greeting, login or CA file.
        let reset = std::io::ErrorKind::ConnectionReset.into();
        assert!(!retryable(&Error::IoError(reset)));
        assert!(!retryable(&Error::DriverError(
            DriverError::TlsNotSupported
        )));
    }

    #[test]
    fn the_connect_budget_is_shared_across_addresses() {
        let budget = Duration::from_secs(10);
        assert_eq!(per_address(budget, 1), budget);
        assert_eq!(per_address(budget, 2), Duration::from_secs(5));
        assert_eq!(per_address(budget, 8), MIN_ATTEMPT);
    }

    #[test]
    fn plaintext_requires_every_address_to_be_loopback() {
        let local: Vec<SocketAddr> = vec![
            "[::1]:3306".parse().unwrap(),
            "127.0.0.1:3306".parse().unwrap(),
        ];
        assert!(all_loopback(&local));
        let mixed = [local[1], "192.0.2.10:3306".parse().unwrap()];
        assert!(!all_loopback(&mixed));
    }
}
