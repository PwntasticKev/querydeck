//! Opt-in end-to-end check of SSH tunnels against a disposable OpenSSH
//! server on 127.0.0.1. Every key is generated for the run, the passphrase is
//! a throwaway, and the tunnel forwards to an in-process echo server. Nothing
//! leaves the machine and ~/.ssh is never written.
//!
//! Run with: cargo test --test ssh_tunnel -- --ignored
#![cfg(unix)]
use querydeck::ssh::{self, Programs, Request, Tunnel, scan_host_keys};
use std::{
    fs,
    io::{Read, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const PASSPHRASE: &str = "throwaway-test-passphrase";

struct Sshd {
    child: Child,
    port: u16,
    dir: PathBuf,
}

impl Drop for Sshd {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = fs::remove_dir_all(&self.dir);
    }
}

fn keygen(path: &Path, passphrase: &str) {
    let status = Command::new("ssh-keygen")
        .args([
            "-q",
            "-t",
            "ed25519",
            "-N",
            passphrase,
            "-C",
            "querydeck-test",
            "-f",
        ])
        .arg(path)
        .status()
        .unwrap();
    assert!(status.success());
}

fn free_port() -> u16 {
    TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

fn start_sshd(passphrase: &str) -> Sshd {
    // Tests run in parallel, each with its own server and directory.
    let port = free_port();
    let dir = std::env::temp_dir().join(format!("querydeck-sshd-{}-{port}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir(&dir).unwrap();
    keygen(&dir.join("host"), "");
    keygen(&dir.join("client"), passphrase);
    fs::copy(dir.join("client.pub"), dir.join("authorized_keys")).unwrap();
    let d = dir.display();
    fs::write(
        dir.join("sshd_config"),
        format!(
            "ListenAddress 127.0.0.1\nPort {port}\nHostKey {d}/host\nPidFile {d}/sshd.pid\n\
             AuthorizedKeysFile {d}/authorized_keys\nStrictModes no\nUsePAM no\n\
             PasswordAuthentication no\nKbdInteractiveAuthentication no\n\
             PubkeyAuthentication yes\nAllowTcpForwarding local\nPermitTTY no\nLogLevel ERROR\n"
        ),
    )
    .unwrap();
    let child = Command::new("/usr/sbin/sshd")
        .args(["-D", "-e", "-f"])
        .arg(dir.join("sshd_config"))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    while TcpStream::connect((Ipv4Addr::LOCALHOST, port)).is_err() {
        assert!(Instant::now() < deadline, "sshd did not start");
        thread::sleep(Duration::from_millis(50));
    }
    Sshd { child, port, dir }
}

fn echo_server() -> u16 {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            thread::spawn(move || {
                let mut stream = stream;
                let mut buffer = [0u8; 1024];
                while let Ok(n) = stream.read(&mut buffer) {
                    if n == 0 || stream.write_all(&buffer[..n]).is_err() {
                        break;
                    }
                }
            });
        }
    });
    port
}

fn programs() -> Programs {
    Programs {
        ssh: "ssh".into(),
        keyscan: "ssh-keyscan".into(),
        keygen: "ssh-keygen".into(),
        askpass: Some(env!("CARGO_BIN_EXE_fixture").into()),
    }
}

fn user() -> String {
    let out = Command::new("id").arg("-un").output().unwrap();
    String::from_utf8(out.stdout).unwrap().trim().to_owned()
}

fn config(sshd: &Sshd, host_key: Option<&str>, secret: &str) -> ssh::Config {
    let request: Request = serde_json::from_value(serde_json::json!({
        "host": "127.0.0.1",
        "port": sshd.port,
        "user": user(),
        "auth": "key",
        "keyPath": sshd.dir.join("client").display().to_string(),
        "hostKey": host_key,
        "secret": secret,
    }))
    .unwrap();
    request.validate().unwrap()
}

fn public_key(path: &Path) -> String {
    let text = fs::read_to_string(path).unwrap();
    let mut parts = text.split_whitespace();
    format!("{} {}", parts.next().unwrap(), parts.next().unwrap())
}

#[test]
#[ignore = "starts a disposable sshd on 127.0.0.1; run with --ignored"]
fn tunnel_verifies_host_keys_and_forwards_through_openssh() {
    let sshd = start_sshd(PASSPHRASE);
    let echo = echo_server();
    let target = ("127.0.0.1", echo);
    let programs = programs();

    // An unknown server is refused before any sign-in.
    let unknown = Tunnel::open_with(&programs, config(&sshd, None, PASSPHRASE), target)
        .err()
        .unwrap();
    assert_eq!(unknown, ssh::HOST_KEY_UNKNOWN);

    // The scan reports the same key and fingerprint that ssh-keygen does.
    let keys = scan_host_keys(&programs, "127.0.0.1", sshd.port).unwrap();
    let host = public_key(&sshd.dir.join("host.pub"));
    assert_eq!(keys[0].text(), host);
    let listed = Command::new("ssh-keygen")
        .arg("-lf")
        .arg(sshd.dir.join("host.pub"))
        .output()
        .unwrap();
    assert!(String::from_utf8_lossy(&listed.stdout).contains(&keys[0].fingerprint));

    // A pinned key that differs from the server's is a hard failure.
    let wrong = public_key(&sshd.dir.join("client.pub"));
    let changed = Tunnel::open_with(&programs, config(&sshd, Some(&wrong), PASSPHRASE), target)
        .err()
        .unwrap();
    assert_eq!(changed, ssh::HOST_KEY_CHANGED);

    // A pinned key of another type is a change too, never a new host.
    let rsa_dir = sshd.dir.join("other");
    fs::create_dir(&rsa_dir).unwrap();
    let status = Command::new("ssh-keygen")
        .args(["-q", "-t", "rsa", "-b", "2048", "-N", "", "-f"])
        .arg(rsa_dir.join("rsa"))
        .status()
        .unwrap();
    assert!(status.success());
    let rsa = public_key(&rsa_dir.join("rsa.pub"));
    let other_type = Tunnel::open_with(&programs, config(&sshd, Some(&rsa), PASSPHRASE), target)
        .err()
        .unwrap();
    assert_eq!(other_type, ssh::HOST_KEY_CHANGED);

    // A wrong passphrase fails sign-in without retrying.
    let denied = Tunnel::open_with(&programs, config(&sshd, Some(&host), "wrong"), target)
        .err()
        .unwrap();
    assert!(denied.contains("sign-in failed"), "{denied}");

    // The confirmed key and the right passphrase open a working tunnel.
    let tunnel =
        Tunnel::open_with(&programs, config(&sshd, Some(&host), PASSPHRASE), target).unwrap();
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, tunnel.port())).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    stream.write_all(b"through the tunnel").unwrap();
    let mut reply = [0u8; 18];
    stream.read_exact(&mut reply).unwrap();
    assert_eq!(&reply, b"through the tunnel");
    drop(stream);

    // Dropping the tunnel stops ssh and closes the local port.
    let port = tunnel.port();
    drop(tunnel);
    let deadline = Instant::now() + Duration::from_secs(5);
    while TcpStream::connect((Ipv4Addr::LOCALHOST, port)).is_ok() {
        assert!(Instant::now() < deadline, "tunnel port stayed open");
        thread::sleep(Duration::from_millis(50));
    }
}

/// With tests/servers.sh, also reach its disposable PostgreSQL and MySQL
/// servers through the tunnel. The database host is "localhost" as the SSH
/// server sees it, so TLS must still verify the certificate for localhost
/// while the socket goes to the tunnel's loopback port.
#[test]
#[ignore = "run tests/servers.sh, which provisions the databases and runs this"]
fn databases_connect_through_the_tunnel_with_verified_tls() {
    let (Ok(password), Ok(ca)) = (
        std::env::var("STRATA_TEST_PASSWORD"),
        std::env::var("STRATA_TEST_CA"),
    ) else {
        eprintln!("Skipped: run tests/servers.sh to provision the databases.");
        return;
    };
    // Through the bridge, ssh would run this test binary as its askpass
    // program, which cannot answer. The test above covers passphrases.
    let sshd = start_sshd("");
    let host_key = public_key(&sshd.dir.join("host.pub"));
    let tunnel = serde_json::json!({
        "host": "127.0.0.1",
        "port": sshd.port,
        "user": user(),
        "auth": "key",
        "keyPath": sshd.dir.join("client").display().to_string(),
        "hostKey": host_key,
    });
    let mut bridge = querydeck::bridge::Bridge::default();
    let (tx, rx) = std::sync::mpsc::channel();
    let mut request = |db: &str, mut action: serde_json::Value| {
        let tx = tx.clone();
        action["id"] = 1.into();
        action["db"] = db.into();
        bridge.dispatch(&action.to_string(), move |reply| tx.send(reply).unwrap());
        rx.recv_timeout(Duration::from_secs(40)).unwrap()
    };
    for (engine, user) in [("postgres", "postgres"), ("mysql", "root")] {
        let port = std::env::var(format!("STRATA_{engine}_PORT")).unwrap();
        let url =
            format!("{engine}://{user}:{password}@localhost:{port}/strata_test?sslmode=require");
        let unverified = request(
            engine,
            serde_json::json!({"op":"test","url":url,"ssh":tunnel}),
        );
        assert!(
            unverified["error"].is_string(),
            "{engine} accepted TLS without the test CA: {unverified}"
        );
        let tested = request(
            engine,
            serde_json::json!({"op":"test","url":url,"ca":ca,"ssh":tunnel}),
        );
        assert!(tested["data"]["version"].is_string(), "{engine}: {tested}");
        let opened = request(
            engine,
            serde_json::json!({"op":"open","url":url,"ca":ca,"ssh":tunnel}),
        );
        assert!(opened["error"].is_null(), "{engine}: {opened}");
        let rows = request(
            engine,
            serde_json::json!({"op":"query","sql":"SELECT 40 + 2"}),
        );
        assert_eq!(rows["data"]["rows"][0][0], "42", "{engine}: {rows}");
        assert!(request(engine, serde_json::json!({"op":"close"}))["error"].is_null());
    }
}
