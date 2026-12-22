//! MySQL connection paths against isolated loopback fixtures: which address
//! `localhost` reaches, what an unreachable host reports, and how TLS
//! certificate problems are explained. macOS only: the fixtures need a
//! dual-stack `localhost` and OpenSSL, and CI runs integration tests there.
#![cfg(target_os = "macos")]
mod fixture;

use fixture::{Authority, FIXTURE_ERROR, FakeMysql, free_port};
use querydeck::{bridge::Bridge, diagnose};
use serde_json::json;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::{sync::mpsc, time::Duration};

// Runs the Connect screen's "test" action and returns its error text.
fn connect(url: &str, ca: Option<&str>) -> String {
    let (tx, rx) = mpsc::channel();
    let message = json!({"id": 1, "db": "fixture", "op": "test", "url": url, "ca": ca});
    Bridge::default().dispatch(&message.to_string(), move |reply| tx.send(reply).unwrap());
    let reply = rx.recv_timeout(Duration::from_secs(30)).unwrap();
    let error = reply["error"].as_str();
    error.expect("the fixture never accepts a login").to_owned()
}

fn plain(host: &str, port: u16) -> String {
    format!("mysql://fixture@{host}:{port}/fixture?sslmode=disable")
}

fn secure(host: &str, port: u16) -> String {
    format!("mysql://fixture@{host}:{port}/fixture?sslmode=require")
}

fn localhost_has_both_families() -> bool {
    let addrs = std::net::ToSocketAddrs::to_socket_addrs(&("localhost", 1))
        .unwrap()
        .collect::<Vec<_>>();
    addrs.iter().any(|a| a.is_ipv4()) && addrs.iter().any(|a| a.is_ipv6())
}

#[test]
fn localhost_reaches_a_server_listening_only_on_127_0_0_1() {
    let server = FakeMysql::start(IpAddr::V4(Ipv4Addr::LOCALHOST), None);
    let error = connect(&plain("localhost", server.port), None);
    assert!(error.contains(FIXTURE_ERROR), "{error}");
    server.finish().unwrap();
}

#[test]
fn localhost_reaches_a_server_listening_only_on_ipv6_loopback() {
    let server = FakeMysql::start(IpAddr::V6(Ipv6Addr::LOCALHOST), None);
    let error = connect(&plain("localhost", server.port), None);
    assert!(error.contains(FIXTURE_ERROR), "{error}");
    server.finish().unwrap();
}

#[test]
fn an_unreachable_host_names_every_address_tried() {
    let port = free_port();
    let error = connect(&plain("localhost", port), None);
    let start = format!("Could not reach MySQL at localhost:{port}. ");
    assert!(error.starts_with(&start), "{error}");
    assert!(
        error.contains("127.0.0.1 refused the connection"),
        "{error}"
    );
    if localhost_has_both_families() {
        assert!(error.contains("::1 refused the connection"), "{error}");
    }
    assert!(
        error.ends_with("listens on this address and port."),
        "{error}"
    );
}

#[test]
fn verified_tls_keeps_the_entered_host_name_after_address_fallback() {
    let ca = Authority::new();
    let identity = ca.identity("short", 2, "DNS:localhost,IP:127.0.0.1");
    let server = FakeMysql::start(IpAddr::V4(Ipv4Addr::LOCALHOST), Some(identity));
    let error = connect(&secure("localhost", server.port), Some(&ca.ca()));
    assert!(error.contains(FIXTURE_ERROR), "{error}");
    server.finish().unwrap();
}

#[test]
fn a_certificate_without_the_host_is_explained() {
    let ca = Authority::new();
    let identity = ca.identity("named", 2, "DNS:db.invalid");
    let server = FakeMysql::start(IpAddr::V4(Ipv4Addr::LOCALHOST), Some(identity));
    let error = connect(&secure("127.0.0.1", server.port), Some(&ca.ca()));
    assert!(error.starts_with(diagnose::HOST_MISMATCH), "{error}");
    assert!(
        server.finish().is_err(),
        "the client must abort the handshake"
    );
}

#[test]
fn a_certificate_from_another_ca_is_explained() {
    let (issuer, other) = (Authority::new(), Authority::new());
    let identity = issuer.identity("foreign", 2, "DNS:localhost,IP:127.0.0.1");
    let server = FakeMysql::start(IpAddr::V4(Ipv4Addr::LOCALHOST), Some(identity));
    let error = connect(&secure("127.0.0.1", server.port), Some(&other.ca()));
    assert!(error.starts_with(diagnose::UNTRUSTED), "{error}");
    assert!(
        server.finish().is_err(),
        "the client must abort the handshake"
    );
}

#[test]
fn long_lived_mysql_certificate_still_requires_a_valid_chain_and_name() {
    let ca = Authority::new();
    let identity = ca.identity("auto", 3650, "DNS:localhost,IP:127.0.0.1");
    let server = FakeMysql::start(IpAddr::V4(Ipv4Addr::LOCALHOST), Some(identity));
    let error = connect(&secure("127.0.0.1", server.port), Some(&ca.ca()));
    assert!(error.contains(FIXTURE_ERROR), "{error}");
    server.finish().unwrap();
}

#[test]
fn rds_certificate_without_extended_key_usage_reaches_mysql() {
    let ca = Authority::new();
    let identity = ca.identity_with_usage("rds", 2, "DNS:localhost", None);
    let server = FakeMysql::start(IpAddr::V4(Ipv4Addr::LOCALHOST), Some(identity));
    let error = connect(&secure("localhost", server.port), Some(&ca.ca()));
    assert!(error.contains(FIXTURE_ERROR), "{error}");
    server.finish().unwrap();
}

#[test]
fn a_client_only_certificate_cannot_authenticate_a_mysql_server() {
    let ca = Authority::new();
    let identity = ca.identity_with_usage("client", 2, "DNS:localhost", Some("clientAuth"));
    let server = FakeMysql::start(IpAddr::V4(Ipv4Addr::LOCALHOST), Some(identity));
    let error = connect(&secure("localhost", server.port), Some(&ca.ca()));
    assert!(
        error.contains("certificate does not allow extended key usage"),
        "{error}"
    );
    assert!(server.finish().is_err());
}
