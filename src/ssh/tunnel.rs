//! The OpenSSH child process behind one database session.
//!
//! The tunnel listens on an ephemeral loopback port and forwards to the
//! database host as the SSH server sees it. It lives as long as the database
//! session that owns it. Every running ssh child is also registered so
//! `shutdown` can stop them when QueryDeck quits, because the app exits
//! without dropping its sessions.
use super::askpass::{self, Askpass, Prompt};
use super::{Auth, Config, HostKey, explain, host_key::parse_scan, valid_host};
use std::{
    collections::BTreeMap,
    fs,
    io::{self, Read},
    net::{Ipv4Addr, TcpListener},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicU64, Ordering},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

const READY: Duration = Duration::from_secs(25);
const SCAN: Duration = Duration::from_secs(20);
const POLL: Duration = Duration::from_millis(25);
const MAX_OUTPUT: usize = 64 * 1024;
const ATTEMPTS: usize = 3;
// OpenSSH logs this at debug1 after every forward is listening. With
// ExitOnForwardFailure a failed bind exits before it.
const READY_MARK: &str = "Entering interactive session.";

struct Process {
    child: Child,
    _dir: PrivateDir,
}

static LIVE: Mutex<BTreeMap<u64, Process>> = Mutex::new(BTreeMap::new());
static NEXT: AtomicU64 = AtomicU64::new(1);

fn live() -> MutexGuard<'static, BTreeMap<u64, Process>> {
    LIVE.lock().unwrap_or_else(|e| e.into_inner())
}

/// Stops every tunnel. Call when QueryDeck quits.
pub fn shutdown() {
    let all = std::mem::take(&mut *live());
    for (_, mut process) in all {
        stop(&mut process.child);
    }
}

/// External programs. Tests substitute their own.
pub struct Programs {
    pub ssh: PathBuf,
    pub keyscan: PathBuf,
    pub keygen: PathBuf,
    /// Run by ssh for password and passphrase prompts. It must call
    /// `askpass::run_if_requested` first.
    pub askpass: Option<PathBuf>,
}

impl Programs {
    pub fn system() -> Self {
        Self {
            ssh: "ssh".into(),
            keyscan: "ssh-keyscan".into(),
            keygen: "ssh-keygen".into(),
            askpass: std::env::current_exe().ok(),
        }
    }
}

/// A private temporary directory, removed on drop.
struct PrivateDir(PathBuf);

impl PrivateDir {
    fn new() -> io::Result<Self> {
        let mut bytes = [0u8; 8];
        getrandom::fill(&mut bytes).map_err(|e| io::Error::other(e.to_string()))?;
        let name: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
        let path = std::env::temp_dir().join(format!("querydeck-ssh-{name}"));
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        builder.create(&path)?;
        Ok(Self(path))
    }

    fn write(&self, name: &str, contents: &str) -> io::Result<PathBuf> {
        let path = self.0.join(name);
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        io::Write::write_all(&mut options.open(&path)?, contents.as_bytes())?;
        Ok(path)
    }
}

impl Drop for PrivateDir {
    fn drop(&mut self) {
        if let Err(e) = fs::remove_dir_all(&self.0) {
            eprintln!("Could not remove the SSH temporary directory: {e}");
        }
    }
}

// OpenSSH expands % tokens in file paths, splits option values on spaces and
// understands forward slashes on every platform, including Windows.
fn literal(path: &str) -> String {
    path.replace('%', "%%")
}

fn quoted(path: &Path) -> String {
    format!(
        "\"{}\"",
        literal(&path.display().to_string()).replace('\\', "/")
    )
}

fn bracketed(host: &str) -> String {
    if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_owned()
    }
}

fn unbracketed(host: &str) -> &str {
    host.trim_start_matches('[').trim_end_matches(']')
}

/// The complete ssh command line. Every security-relevant option is set
/// explicitly and no configuration file is read, so a user or system
/// ssh_config cannot weaken host key checking or add forwards and commands.
pub(crate) fn arguments(
    config: &Config,
    pinned: Option<&Path>,
    local: u16,
    target: (&str, u16),
    batch: bool,
) -> Vec<String> {
    let known = match pinned {
        Some(path) => format!("\"~/.ssh/known_hosts\" {}", quoted(path)),
        None => "\"~/.ssh/known_hosts\"".into(),
    };
    let mut options = vec![
        ("BatchMode", if batch { "yes" } else { "no" }.to_owned()),
        ("LogLevel", "DEBUG1".into()),
        ("StrictHostKeyChecking", "yes".into()),
        ("UserKnownHostsFile", known),
        ("UpdateHostKeys", "no".into()),
        ("CheckHostIP", "no".into()),
        ("ExitOnForwardFailure", "yes".into()),
        ("ConnectTimeout", "10".into()),
        ("ServerAliveInterval", "15".into()),
        ("ServerAliveCountMax", "3".into()),
        ("NumberOfPasswordPrompts", "1".into()),
        ("ControlMaster", "no".into()),
        ("ControlPath", "none".into()),
        ("ForwardAgent", "no".into()),
        ("ForwardX11", "no".into()),
        ("PermitLocalCommand", "no".into()),
    ];
    // A pinned key also fixes the algorithm, so a server offering another
    // key type is refused instead of looking like a new host.
    if let Some(key) = &config.host_key {
        options.push(("HostKeyAlgorithms", key.algorithms().into()));
    }
    match config.auth {
        Auth::Password => options.extend([
            (
                "PreferredAuthentications",
                "password,keyboard-interactive".into(),
            ),
            ("PubkeyAuthentication", "no".into()),
        ]),
        Auth::Key => options.extend([
            ("PreferredAuthentications", "publickey".into()),
            ("IdentitiesOnly", "yes".into()),
            ("IdentityAgent", "none".into()),
            ("PasswordAuthentication", "no".into()),
            ("KbdInteractiveAuthentication", "no".into()),
        ]),
        Auth::Agent => options.extend([
            ("PreferredAuthentications", "publickey".into()),
            ("PasswordAuthentication", "no".into()),
            ("KbdInteractiveAuthentication", "no".into()),
        ]),
    }
    let mut args: Vec<String> = ["-N", "-T", "-F", "none"].map(String::from).into();
    for (key, value) in options {
        args.extend(["-o".into(), format!("{key}={value}")]);
    }
    if let Some(path) = &config.key_path {
        args.extend(["-i".into(), literal(path)]);
    }
    args.extend([
        "-L".into(),
        format!("127.0.0.1:{local}:{}:{}", bracketed(target.0), target.1),
        "-p".into(),
        config.port.to_string(),
        "-l".into(),
        config.user.clone(),
        "--".into(),
        unbracketed(&config.host).to_owned(),
    ]);
    args
}

fn free_port() -> io::Result<u16> {
    Ok(TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?
        .local_addr()?
        .port())
}

fn hide_console(command: &mut Command) -> &mut Command {
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(command, 0x0800_0000);
    command
}

/// Collects up to `MAX_OUTPUT` bytes and keeps draining so the child never
/// blocks on a full pipe.
fn collect(mut pipe: impl Read + Send + 'static) -> (Arc<Mutex<String>>, JoinHandle<()>) {
    let text = Arc::new(Mutex::new(String::new()));
    let sink = text.clone();
    let thread = thread::spawn(move || {
        let mut buffer = [0u8; 4096];
        while let Ok(n) = pipe.read(&mut buffer) {
            if n == 0 {
                break;
            }
            if let Ok(mut text) = sink.lock() {
                text.push_str(&String::from_utf8_lossy(&buffer[..n]));
                // Keep the most recent output, starting at a line.
                if text.len() > MAX_OUTPUT {
                    let mut cut = text.len() - MAX_OUTPUT / 2;
                    while !text.is_char_boundary(cut) {
                        cut += 1;
                    }
                    let start = text[cut..].find('\n').map_or(cut, |i| cut + i + 1);
                    text.drain(..start);
                }
            }
        }
    });
    (text, thread)
}

fn settle(thread: JoinHandle<()>) {
    // A grandchild can hold the pipe open. Do not wait for it indefinitely.
    let deadline = Instant::now() + Duration::from_secs(1);
    while !thread.is_finished() && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(10));
    }
}

fn read(text: &Mutex<String>) -> String {
    text.lock().map(|t| t.clone()).unwrap_or_default()
}

fn stop(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

enum Failure {
    PortTaken,
    Fatal(String),
}

pub struct Tunnel {
    id: u64,
    port: u16,
    stderr: Arc<Mutex<String>>,
}

impl Tunnel {
    pub fn open(config: Config, target: (&str, u16)) -> Result<Self, String> {
        Self::open_with(&Programs::system(), config, target)
    }

    pub fn open_with(
        programs: &Programs,
        mut config: Config,
        target: (&str, u16),
    ) -> Result<Self, String> {
        if !valid_host(target.0) || target.1 == 0 {
            return Err("Enter the database host as the SSH server reaches it.".into());
        }
        let dir = PrivateDir::new().map_err(|e| format!("Cannot prepare the SSH tunnel. {e}"))?;
        let pinned = match &config.host_key {
            Some(key) => Some(
                dir.write(
                    "known_hosts",
                    &key.known_hosts_line(&config.host, config.port),
                )
                .map_err(|e| format!("Cannot prepare the SSH tunnel. {e}"))?,
            ),
            None => None,
        };
        let pinned_key = config.host_key.is_some();
        let askpass = match config.secret.take() {
            Some(secret) => {
                let kind = match config.auth {
                    Auth::Key => Prompt::Passphrase,
                    _ => Prompt::Password,
                };
                let program = programs
                    .askpass
                    .clone()
                    .ok_or("Cannot locate QueryDeck to answer the SSH prompt.")?;
                let server = Askpass::start(secret, kind)
                    .map_err(|e| format!("Cannot prepare the SSH sign-in. {e}"))?;
                Some((program, server))
            }
            None => None,
        };
        for _ in 0..ATTEMPTS {
            if let Some((_, server)) = &askpass {
                server.rearm();
            }
            let port = free_port().map_err(|e| format!("Cannot reserve a local port. {e}"))?;
            let args = arguments(&config, pinned.as_deref(), port, target, askpass.is_none());
            let mut command = Command::new(&programs.ssh);
            command
                .args(&args)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .env_remove("SSH_ASKPASS")
                .env_remove(askpass::ADDR_VAR)
                .env_remove(askpass::TOKEN_VAR);
            if let Some((program, server)) = &askpass {
                command
                    .env("SSH_ASKPASS", program)
                    .env("SSH_ASKPASS_REQUIRE", "force")
                    .envs(server.env());
                // OpenSSH before 8.4 ignores SSH_ASKPASS_REQUIRE and needs DISPLAY.
                if std::env::var_os("DISPLAY").is_none() {
                    command.env("DISPLAY", "querydeck:0");
                }
            }
            let mut child = hide_console(&mut command).spawn().map_err(|e| {
                if e.kind() == io::ErrorKind::NotFound {
                    "The OpenSSH client (ssh) was not found. Install OpenSSH to use SSH tunnels."
                        .to_owned()
                } else {
                    format!("Cannot start ssh. {e}")
                }
            })?;
            let (stderr, reader) = collect(child.stderr.take().expect("piped stderr"));
            match wait_ready(&mut child, &stderr, reader) {
                Ok(()) => {
                    let id = NEXT.fetch_add(1, Ordering::Relaxed);
                    live().insert(id, Process { child, _dir: dir });
                    return Ok(Self { id, port, stderr });
                }
                Err(Failure::PortTaken) => continue,
                Err(Failure::Fatal(message)) if message == super::HOST_KEY_UNKNOWN => {
                    // A trusted key exists, so a different one is a change,
                    // never a new host to confirm.
                    let known = pinned_key || in_known_hosts(programs, &config.host, config.port);
                    return Err(if known {
                        super::HOST_KEY_CHANGED.into()
                    } else {
                        message
                    });
                }
                // The server no longer offers the pinned key's type.
                Err(Failure::Fatal(message))
                    if pinned_key && message.contains("no matching host key type") =>
                {
                    return Err(super::HOST_KEY_CHANGED.into());
                }
                Err(Failure::Fatal(message)) => return Err(message),
            }
        }
        Err("Cannot reserve a local port for the SSH tunnel. Try again.".into())
    }

    /// The loopback port that forwards to the database.
    pub fn port(&self) -> u16 {
        self.port
    }

    /// Prefer the SSH explanation when a database connection through the
    /// tunnel fails because the SSH side failed.
    pub fn diagnose(&mut self, error: String) -> String {
        let text = read(&self.stderr);
        if text.contains("open failed") {
            return explain(&text);
        }
        let exited = live()
            .get_mut(&self.id)
            .is_none_or(|p| !matches!(p.child.try_wait(), Ok(None)));
        if exited {
            return format!("The SSH tunnel closed. {}", explain(&text));
        }
        error
    }
}

impl Drop for Tunnel {
    fn drop(&mut self) {
        let process = live().remove(&self.id);
        if let Some(mut process) = process {
            stop(&mut process.child);
        }
    }
}

// Whether the user's known_hosts already lists any key for this host.
fn in_known_hosts(programs: &Programs, host: &str, port: u16) -> bool {
    let host = unbracketed(host);
    let name = if port == 22 {
        host.to_owned()
    } else {
        format!("[{host}]:{port}")
    };
    let mut command = Command::new(&programs.keygen);
    command
        .args(["-F", &name])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    hide_console(&mut command)
        .status()
        .is_ok_and(|status| status.success())
}

fn wait_ready(
    child: &mut Child,
    stderr: &Mutex<String>,
    reader: JoinHandle<()>,
) -> Result<(), Failure> {
    let deadline = Instant::now() + READY;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => {
                settle(reader);
                let text = read(stderr);
                if text.contains("Address already in use")
                    || text.contains("cannot listen to port")
                    || text.contains("Could not request local forwarding")
                {
                    return Err(Failure::PortTaken);
                }
                return Err(Failure::Fatal(explain(&text)));
            }
            Ok(None) => {}
            Err(e) => {
                stop(child);
                return Err(Failure::Fatal(format!("Cannot monitor ssh. {e}")));
            }
        }
        // Wait for ssh itself to report the forward. Probing the port
        // could reach another program that took it first.
        if read(stderr).contains(READY_MARK) {
            return Ok(());
        }
        if Instant::now() >= deadline {
            stop(child);
            return Err(Failure::Fatal(
                "SSH did not finish connecting within 25 seconds. Check the host and sign-in details.".into(),
            ));
        }
        thread::sleep(POLL);
    }
}

/// Reads the SSH server's host keys for the user to compare. The result is
/// untrusted until the user confirms a fingerprint.
pub fn scan_host_keys(programs: &Programs, host: &str, port: u16) -> Result<Vec<HostKey>, String> {
    if !valid_host(host) || port == 0 {
        return Err("Enter the SSH hostname or IP address and port.".into());
    }
    let mut command = Command::new(&programs.keyscan);
    command
        .args([
            "-T",
            "10",
            "-t",
            "ed25519,ecdsa,rsa",
            "-p",
            &port.to_string(),
            "--",
        ])
        .arg(unbracketed(host))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = hide_console(&mut command).spawn().map_err(|e| {
        if e.kind() == io::ErrorKind::NotFound {
            "The OpenSSH client (ssh-keyscan) was not found. Install OpenSSH to use SSH tunnels."
                .to_owned()
        } else {
            format!("Cannot start ssh-keyscan. {e}")
        }
    })?;
    let (stdout, reader) = collect(child.stdout.take().expect("piped stdout"));
    let deadline = Instant::now() + SCAN;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => thread::sleep(POLL),
            _ => {
                stop(&mut child);
                return Err("Timed out reading the SSH host key.".into());
            }
        }
    }
    settle(reader);
    let keys = parse_scan(&read(&stdout));
    if keys.is_empty() {
        return Err("Could not read the SSH host key. Check the SSH host and port.".into());
    }
    Ok(keys)
}

#[cfg(test)]
mod tests {
    use super::super::{Request, host_key::tests::sample};
    use super::*;

    fn config(auth: Auth, key_path: Option<&str>) -> Config {
        Config {
            host: "bastion.example.invalid".into(),
            port: 2222,
            user: "deploy".into(),
            auth,
            key_path: key_path.map(String::from),
            host_key: None,
            secret: None,
        }
    }

    fn option<'a>(args: &'a [String], key: &str) -> Vec<&'a str> {
        args.windows(2)
            .filter(|w| w[0] == "-o")
            .filter_map(|w| w[1].strip_prefix(&format!("{key}=")))
            .collect()
    }

    #[test]
    fn command_line_forces_strict_host_keys_and_no_config() {
        let pinned = Path::new("/tmp/q dir/known_hosts");
        let args = arguments(
            &config(Auth::Agent, None),
            Some(pinned),
            40000,
            ("db.internal", 5432),
            true,
        );
        assert_eq!(&args[..4], ["-N", "-T", "-F", "none"]);
        assert_eq!(option(&args, "StrictHostKeyChecking"), ["yes"]);
        assert_eq!(option(&args, "UpdateHostKeys"), ["no"]);
        assert_eq!(option(&args, "BatchMode"), ["yes"]);
        assert_eq!(option(&args, "ForwardAgent"), ["no"]);
        assert_eq!(
            option(&args, "UserKnownHostsFile"),
            ["\"~/.ssh/known_hosts\" \"/tmp/q dir/known_hosts\""]
        );
        assert!(
            args.windows(2)
                .any(|w| w == ["-L", "127.0.0.1:40000:db.internal:5432"])
        );
        assert_eq!(
            &args[args.len() - 6..],
            [
                "-p",
                "2222",
                "-l",
                "deploy",
                "--",
                "bastion.example.invalid"
            ]
        );
    }

    #[test]
    fn each_sign_in_method_limits_what_ssh_tries() {
        let password = arguments(&config(Auth::Password, None), None, 1, ("db", 1), false);
        assert_eq!(option(&password, "PubkeyAuthentication"), ["no"]);
        assert_eq!(option(&password, "BatchMode"), ["no"]);
        let key = arguments(&config(Auth::Key, Some("/k/id")), None, 1, ("db", 1), true);
        assert_eq!(option(&key, "IdentitiesOnly"), ["yes"]);
        assert_eq!(option(&key, "IdentityAgent"), ["none"]);
        assert_eq!(option(&key, "PasswordAuthentication"), ["no"]);
        assert!(key.windows(2).any(|w| w == ["-i", "/k/id"]));
        let agent = arguments(&config(Auth::Agent, None), None, 1, ("db", 1), true);
        assert!(!agent.iter().any(|a| a == "-i"));
        assert_eq!(
            option(&agent, "UserKnownHostsFile"),
            ["\"~/.ssh/known_hosts\""]
        );
    }

    #[test]
    fn ipv6_targets_are_bracketed_for_the_forward() {
        let mut c = config(Auth::Agent, None);
        c.host = "[fe80::1]".into();
        let args = arguments(&c, None, 9, ("::1", 3306), true);
        assert!(
            args.windows(2)
                .any(|w| w == ["-L", "127.0.0.1:9:[::1]:3306"])
        );
        assert_eq!(args.last().unwrap(), "fe80::1");
    }

    #[test]
    fn invalid_targets_never_start_ssh() {
        let programs = Programs {
            ssh: "/nonexistent/ssh".into(),
            keyscan: "/nonexistent/ssh-keyscan".into(),
            keygen: "/nonexistent/ssh-keygen".into(),
            askpass: None,
        };
        let err = Tunnel::open_with(
            &programs,
            config(Auth::Agent, None),
            ("-oProxyCommand=x", 5432),
        )
        .err()
        .unwrap();
        assert!(err.contains("database host"), "{err}");
        let missing = Tunnel::open_with(&programs, config(Auth::Agent, None), ("db", 5432))
            .err()
            .unwrap();
        assert!(missing.contains("not found"), "{missing}");
        assert!(scan_host_keys(&programs, "-oX", 22).is_err());
    }

    #[test]
    fn private_dir_is_owner_only_and_removed() {
        let dir = PrivateDir::new().unwrap();
        let path = dir.0.clone();
        let file = dir.write("known_hosts", "x").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o700
            );
            assert_eq!(
                fs::metadata(&file).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        assert!(dir.write("known_hosts", "y").is_err(), "never overwrite");
        drop(dir);
        assert!(!path.exists());
    }

    /// A stand-in for ssh that prints the given error and exits, so the
    /// lifecycle and error mapping run without any network access.
    #[cfg(unix)]
    fn fake_ssh(dir: &Path, stderr: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let path = dir.join("ssh");
        fs::write(
            &path,
            format!("#!/bin/sh\nprintf '%s\\n' '{stderr}' >&2\nexit 255\n"),
        )
        .unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
        path
    }

    #[cfg(unix)]
    #[test]
    fn ssh_failures_map_to_host_key_messages() {
        use super::super::{HOST_KEY_CHANGED, HOST_KEY_UNKNOWN};
        let unknown =
            "No ECDSA host key is known for [b]:2222 and you have requested strict checking.";
        let changed = "WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!";
        // (ssh error, pinned key, user's known_hosts lists the host, expected)
        let cases = [
            (unknown, false, false, HOST_KEY_UNKNOWN),
            // Another key type is already trusted: never offer a new key.
            (unknown, true, false, HOST_KEY_CHANGED),
            (unknown, false, true, HOST_KEY_CHANGED),
            (changed, true, false, HOST_KEY_CHANGED),
        ];
        let scratch = PrivateDir::new().unwrap();
        for (i, (stderr, pinned, known, expected)) in cases.into_iter().enumerate() {
            let sub = scratch.0.join(i.to_string());
            fs::create_dir(&sub).unwrap();
            let programs = Programs {
                ssh: fake_ssh(&sub, stderr),
                keyscan: "/nonexistent".into(),
                keygen: if known {
                    "/usr/bin/true"
                } else {
                    "/usr/bin/false"
                }
                .into(),
                askpass: Some("/nonexistent/askpass".into()),
            };
            let mut request = serde_json::json!({
                "host": "bastion.example.invalid", "port": 2222, "user": "deploy",
                "auth": "password", "secret": "not-a-real-password",
            });
            if pinned {
                request["hostKey"] = sample("ssh-ed25519", 5).into();
            }
            let request: Request = serde_json::from_value(request).unwrap();
            let err = Tunnel::open_with(&programs, request.validate().unwrap(), ("db", 5432))
                .err()
                .unwrap();
            assert_eq!(err, expected, "case {i}");
        }
    }

    #[test]
    fn pinned_keys_fix_the_algorithm_and_paths_are_literal() {
        let mut c = config(Auth::Key, Some("/keys/100%/id"));
        c.host_key = Some(HostKey::parse(&sample("ssh-ed25519", 1)).unwrap());
        let args = arguments(
            &c,
            Some(Path::new("/tmp/a%b/known_hosts")),
            1,
            ("db", 1),
            true,
        );
        assert_eq!(option(&args, "HostKeyAlgorithms"), ["ssh-ed25519"]);
        assert!(args.windows(2).any(|w| w == ["-i", "/keys/100%%/id"]));
        assert_eq!(
            option(&args, "UserKnownHostsFile"),
            ["\"~/.ssh/known_hosts\" \"/tmp/a%%b/known_hosts\""]
        );
        let unpinned = arguments(&config(Auth::Agent, None), None, 1, ("db", 1), true);
        assert!(option(&unpinned, "HostKeyAlgorithms").is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn shutdown_stops_every_registered_ssh_and_removes_its_files() {
        let dir = PrivateDir::new().unwrap();
        let path = dir.0.clone();
        let child = Command::new("/bin/sleep").arg("30").spawn().unwrap();
        let pid = child.id();
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        live().insert(id, Process { child, _dir: dir });
        let tunnel = Tunnel {
            id,
            port: 1,
            stderr: Arc::default(),
        };
        shutdown();
        assert!(!path.exists());
        let alive = Command::new("/bin/kill")
            .args(["-0", &pid.to_string()])
            .stderr(Stdio::null())
            .status()
            .unwrap();
        assert!(!alive.success(), "ssh stand-in still running");
        // Dropping after shutdown is harmless.
        drop(tunnel);
    }
}
