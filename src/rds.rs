//! Amazon's public RDS certificate authorities, included so RDS and Aurora
//! hosts verify without a downloaded bundle. They are trusted only for hosts
//! under rds.amazonaws.com, never for other servers.
//!
//! The bundle is an unmodified copy of
//! https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
use crate::private_dir::PrivateDir;
use std::path::{Path, PathBuf};

pub(crate) const BUNDLE: &str = include_str!("certs/rds-global-bundle.pem");

/// GovCloud and China use separate authorities that this bundle lacks.
/// Keep in step with `amazonRds` in ui/engines.mjs.
pub(crate) fn covers(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    host.strip_suffix(".rds.amazonaws.com")
        .is_some_and(|name| !name.rsplit('.').next().unwrap_or("").starts_with("us-gov-"))
}

/// The bundle on disk, for the MySQL driver, which reads roots from a path
/// each time it connects. Keep it for as long as the session, because
/// cancellation opens another connection.
pub(crate) struct BundleFile {
    path: PathBuf,
    _dir: PrivateDir,
}

impl BundleFile {
    pub(crate) fn new() -> Result<Self, String> {
        let error = |e: std::io::Error| format!("Cannot prepare the Amazon RDS certificates. {e}");
        let dir = PrivateDir::new().map_err(error)?;
        let path = dir.write("rds.pem", BUNDLE).map_err(error)?;
        Ok(Self { path, _dir: dir })
    }

    pub(crate) fn path(&self) -> &Path {
        &self.path
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use mysql::{Conn, OptsBuilder, SslOpts};
    use std::io::{Read, Write};

    #[test]
    fn only_hosts_signed_by_the_bundle_are_covered() {
        assert!(covers("main.c0example.us-east-1.rds.amazonaws.com"));
        assert!(covers("Main.C0example.EU-WEST-1.RDS.amazonaws.com"));
        for host in [
            "localhost",
            "rds.amazonaws.com",
            "db.example.com",
            "x.us-east-1.rds.amazonaws.com.example.com",
            "x.evilrds.amazonaws.com",
            "x.us-gov-west-1.rds.amazonaws.com",
            "x.rds.cn-north-1.amazonaws.com.cn",
        ] {
            assert!(!covers(host), "{host}");
        }
    }

    #[test]
    fn the_bundle_file_is_removed_with_its_session() {
        let file = BundleFile::new().unwrap();
        let path = file.path().to_owned();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), BUNDLE);
        drop(file);
        assert!(!path.exists());
    }

    // The driver parses every root before its TLS hello, so a server that
    // sees the hello proves the driver accepts the whole bundle.
    #[test]
    fn the_mysql_driver_loads_the_whole_bundle() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(std::time::Duration::from_secs(10)))
                .unwrap();
            // Protocol 10 greeting that offers TLS.
            let mut body = b"\x0a8.4.0\0\x01\0\0\0abcdefgh\0".to_vec();
            body.extend(0x8a00u16.to_le_bytes()); // secure connection, TLS, 4.1
            body.extend(b"\x21\x02\0");
            body.extend(0x0008u16.to_le_bytes()); // plugin auth
            body.extend(b"\x15\0\0\0\0\0\0\0\0\0\0abcdefghijkl\0mysql_native_password\0");
            let mut packet = vec![body.len() as u8, 0, 0, 0];
            packet.extend(body);
            stream.write_all(&packet).unwrap();
            let mut request = [0; 36];
            stream.read_exact(&mut request).unwrap();
            let mut hello = [0; 1];
            stream.read_exact(&mut hello).map(|()| hello[0])
        });
        let file = BundleFile::new().unwrap();
        let options = OptsBuilder::new()
            .ip_or_hostname(Some("127.0.0.1"))
            .tcp_port(port)
            .prefer_socket(false)
            .ssl_opts(SslOpts::default().with_root_cert_path(Some(file.path().to_owned())));
        let error = Conn::new(options).err().unwrap();
        let hello = server.join().unwrap();
        assert_eq!(hello.ok(), Some(0x16), "{error}");
    }
}
