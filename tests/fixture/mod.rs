//! Isolated stand-ins for a MySQL server: a disposable CA and a loopback
//! listener that speaks just enough of the MySQL protocol to reach TCP, TLS
//! and authentication. Nothing touches a real server or stored credentials.
#![allow(dead_code)]
use native_tls::{Identity, TlsAcceptor};
use std::{
    io::{ErrorKind, Read, Write},
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::atomic::{AtomicU32, Ordering},
    thread::JoinHandle,
    time::{Duration, Instant},
};

pub const FIXTURE_ERROR: &str = "QueryDeck fixture reached";

static NEXT: AtomicU32 = AtomicU32::new(0);

/// A two-day CA in a fresh temporary directory, removed on drop.
pub struct Authority {
    pub dir: PathBuf,
}

impl Drop for Authority {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn openssl(dir: &Path, args: &[&str]) {
    let out = Command::new("openssl")
        .args(args)
        .current_dir(dir)
        .stdin(Stdio::null())
        .output()
        .expect("openssl must be on PATH to build test certificates");
    assert!(
        out.status.success(),
        "openssl {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

impl Authority {
    pub fn new() -> Self {
        let dir = std::env::temp_dir().join(format!(
            "querydeck-tls-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(
            dir.join("ca.ext"),
            "basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n",
        )
        .unwrap();
        let key = ["genpkey", "-algorithm", "RSA", "-out", "ca.key"];
        openssl(&dir, &key);
        let subject = "/CN=QueryDeck disposable test CA";
        openssl(
            &dir,
            &[
                "req", "-new", "-key", "ca.key", "-subj", subject, "-out", "ca.csr",
            ],
        );
        openssl(
            &dir,
            &[
                "x509", "-req", "-in", "ca.csr", "-signkey", "ca.key", "-days", "2", "-sha256",
                "-extfile", "ca.ext", "-out", "ca.pem",
            ],
        );
        Self { dir }
    }

    pub fn ca(&self) -> String {
        self.dir.join("ca.pem").to_str().unwrap().to_owned()
    }

    /// Issues a server certificate valid for `days`, as a TLS identity.
    pub fn identity(&self, name: &str, days: u32, san: &str) -> Identity {
        self.identity_with_usage(name, days, san, Some("serverAuth"))
    }

    pub fn identity_with_usage(
        &self,
        name: &str,
        days: u32,
        san: &str,
        usage: Option<&str>,
    ) -> Identity {
        let eku = usage
            .map(|u| format!("extendedKeyUsage={u}\n"))
            .unwrap_or_default();
        let ext = format!(
            "subjectAltName={san}\n{eku}basicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\n"
        );
        let (key, csr, pem, extfile) = (
            format!("{name}.key"),
            format!("{name}.csr"),
            format!("{name}.pem"),
            format!("{name}.ext"),
        );
        std::fs::write(self.dir.join(&extfile), ext).unwrap();
        openssl(&self.dir, &["genpkey", "-algorithm", "RSA", "-out", &key]);
        let subject = "/CN=QueryDeck fixture server";
        openssl(
            &self.dir,
            &["req", "-new", "-key", &key, "-subj", subject, "-out", &csr],
        );
        openssl(
            &self.dir,
            &[
                "x509",
                "-req",
                "-in",
                &csr,
                "-CA",
                "ca.pem",
                "-CAkey",
                "ca.key",
                "-CAcreateserial",
                "-days",
                &days.to_string(),
                "-sha256",
                "-extfile",
                &extfile,
                "-out",
                &pem,
            ],
        );
        let cert = std::fs::read(self.dir.join(pem)).unwrap();
        let key = std::fs::read(self.dir.join(key)).unwrap();
        Identity::from_pkcs8(&cert, &key).unwrap()
    }
}

/// A loopback port free on both 127.0.0.1 and ::1, so a test controls which
/// family listens.
pub fn free_port() -> u16 {
    for _ in 0..20 {
        let v4 = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = v4.local_addr().unwrap().port();
        if TcpListener::bind((Ipv6Addr::LOCALHOST, port)).is_ok() {
            return port;
        }
    }
    panic!("no loopback port free on both address families");
}

fn packet(seq: u8, payload: &[u8]) -> Vec<u8> {
    let len = (payload.len() as u32).to_le_bytes();
    [&len[..3], &[seq], payload].concat()
}

fn read_packet(stream: &mut impl Read) -> std::io::Result<(u8, Vec<u8>)> {
    let mut head = [0u8; 4];
    stream.read_exact(&mut head)?;
    let len = u32::from_le_bytes([head[0], head[1], head[2], 0]) as usize;
    let mut body = vec![0; len];
    stream.read_exact(&mut body)?;
    Ok((head[3], body))
}

// ERROR 1045 with the 4.1 SQL state marker.
fn access_denied(seq: u8) -> Vec<u8> {
    let payload = [
        &[0xff, 0x15, 0x04, b'#'][..],
        b"28000",
        FIXTURE_ERROR.as_bytes(),
    ]
    .concat();
    packet(seq, &payload)
}

// Protocol 10 greeting that offers TLS and native password auth.
fn greeting() -> Vec<u8> {
    const CAPS: u32 = 0x1 | 0x8 | 0x200 | 0x800 | 0x8000 | 0x80000;
    let caps = CAPS.to_le_bytes();
    let payload = [
        &[10][..],
        b"8.4.0-querydeck-fixture\0",
        &7u32.to_le_bytes(),
        b"abcdefgh\0",
        &caps[..2],
        &[0x21, 0x02, 0x00],
        &caps[2..],
        &[21],
        &[0; 10],
        b"ijklmnopqrst\0",
        b"mysql_native_password\0",
    ]
    .concat();
    packet(0, &payload)
}

/// How long the fake server waits for the client at each step.
const STEP: Duration = Duration::from_secs(10);

/// Accepts one connection on `ip` and refuses login with [`FIXTURE_ERROR`].
/// With an identity it first completes the TLS upgrade the client asks for.
/// The same port is free on the other loopback family, so `localhost` has to
/// fall back to reach it.
pub struct FakeMysql {
    pub port: u16,
    pub handle: JoinHandle<Result<(), String>>,
}

impl FakeMysql {
    pub fn start(ip: IpAddr, identity: Option<Identity>) -> Self {
        let other: IpAddr = match ip {
            IpAddr::V4(_) => Ipv6Addr::LOCALHOST.into(),
            IpAddr::V6(_) => Ipv4Addr::LOCALHOST.into(),
        };
        for _ in 0..20 {
            // Keep this listener: it holds the port until the client arrives.
            let listener = TcpListener::bind(SocketAddr::new(ip, 0)).unwrap();
            let port = listener.local_addr().unwrap().port();
            if TcpListener::bind(SocketAddr::new(other, port)).is_ok() {
                let handle = std::thread::spawn(move || serve(listener, identity));
                return Self { port, handle };
            }
        }
        panic!("no port free on both loopback families");
    }

    /// The server-side outcome, such as the client aborting the TLS handshake.
    /// Every step is time-limited, so this always returns.
    pub fn finish(self) -> Result<(), String> {
        self.handle.join().unwrap()
    }
}

fn accept(listener: &TcpListener) -> std::io::Result<TcpStream> {
    listener.set_nonblocking(true)?;
    let deadline = Instant::now() + STEP;
    loop {
        match listener.accept() {
            Ok((stream, _)) => {
                stream.set_nonblocking(false)?;
                stream.set_read_timeout(Some(STEP))?;
                stream.set_write_timeout(Some(STEP))?;
                return Ok(stream);
            }
            Err(e) if e.kind() == ErrorKind::WouldBlock && Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(e) => return Err(e),
        }
    }
}

fn serve(listener: TcpListener, identity: Option<Identity>) -> Result<(), String> {
    let text = |e: &dyn std::fmt::Display| e.to_string();
    let mut stream = accept(&listener).map_err(|e| text(&e))?;
    let Some(identity) = identity else {
        return stream.write_all(&access_denied(0)).map_err(|e| text(&e));
    };
    stream.write_all(&greeting()).map_err(|e| text(&e))?;
    let (seq, _ssl_request) = read_packet(&mut stream).map_err(|e| text(&e))?;
    let acceptor = TlsAcceptor::new(identity).map_err(|e| text(&e))?;
    let mut tls = acceptor.accept(stream).map_err(|e| text(&e))?;
    let (login, _) = read_packet(&mut tls).map_err(|e| text(&e))?;
    if login != seq + 1 {
        return Err(format!("login packet out of order: {login}"));
    }
    tls.write_all(&access_denied(login + 1))
        .map_err(|e| text(&e))
}
