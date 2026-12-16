//! Hands one SSH password or key passphrase to the OpenSSH client without
//! putting it on a command line, in the environment or on disk.
//!
//! OpenSSH runs `SSH_ASKPASS` for each prompt. QueryDeck points it at its own
//! executable, which detects the variables below, asks this process for the
//! secret over loopback with a one-time random token and prints it for ssh.
//! The secret is released once, only for the expected kind of prompt, so a
//! host key question or a second-factor prompt never receives it.
use std::{
    io::{self, Read, Write},
    net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread::{self, JoinHandle},
    time::Duration,
};

pub const ADDR_VAR: &str = "QUERYDECK_ASKPASS_ADDR";
pub const TOKEN_VAR: &str = "QUERYDECK_ASKPASS_TOKEN";
const MAX_REQUEST: u64 = 4096;
const MAX_SECRET: u64 = 64 * 1024;
const IO_WAIT: Duration = Duration::from_secs(3);
const POLL: Duration = Duration::from_millis(25);

/// Memory holding a password or passphrase. It is overwritten when dropped
/// and never printed by `Debug`.
pub struct Secret(Vec<u8>);

impl Secret {
    pub fn new(text: String) -> Self {
        Self(text.into_bytes())
    }
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

impl Drop for Secret {
    fn drop(&mut self) {
        for byte in self.0.iter_mut() {
            // Volatile so the compiler cannot drop the wipe as a dead store.
            unsafe { std::ptr::write_volatile(byte, 0) };
        }
    }
}

impl std::fmt::Debug for Secret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Secret(redacted)")
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Prompt {
    Password,
    Passphrase,
}

impl Prompt {
    fn accepts(self, prompt: &str) -> bool {
        let prompt = prompt.to_ascii_lowercase();
        // Never answer host key confirmations, whatever else they say.
        if prompt.contains("yes/no") || prompt.contains("fingerprint") {
            return false;
        }
        match self {
            Self::Password => prompt.contains("password"),
            Self::Passphrase => prompt.contains("passphrase"),
        }
    }
}

pub struct Askpass {
    addr: SocketAddr,
    token: String,
    stop: Arc<AtomicBool>,
    served: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Askpass {
    pub fn start(secret: Secret, kind: Prompt) -> io::Result<Self> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        listener.set_nonblocking(true)?;
        let addr = listener.local_addr()?;
        let token = random_token()?;
        let stop = Arc::new(AtomicBool::new(false));
        let served = Arc::new(AtomicBool::new(false));
        let thread = {
            let state = Shared {
                token: token.clone(),
                secret,
                kind,
                served: served.clone(),
            };
            let stop = stop.clone();
            thread::spawn(move || serve(listener, Arc::new(state), &stop))
        };
        Ok(Self {
            addr,
            token,
            stop,
            served,
            thread: Some(thread),
        })
    }

    /// Allows one more answer, for a fresh ssh attempt after a local port
    /// clash. Never call it after a failed sign-in.
    pub fn rearm(&self) {
        self.served.store(false, Ordering::SeqCst);
    }

    /// Variables for the ssh child, which passes them on to its askpass program.
    pub fn env(&self) -> [(&'static str, String); 2] {
        [
            (ADDR_VAR, self.addr.to_string()),
            (TOKEN_VAR, self.token.clone()),
        ]
    }
}

impl Drop for Askpass {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

fn random_token() -> io::Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|e| io::Error::other(e.to_string()))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

struct Shared {
    token: String,
    secret: Secret,
    kind: Prompt,
    served: Arc<AtomicBool>,
}

fn serve(listener: TcpListener, state: Arc<Shared>, stop: &AtomicBool) {
    while !stop.load(Ordering::SeqCst) {
        match listener.accept() {
            // One thread per request, so an idle local connection cannot
            // hold up ssh's prompt.
            Ok((stream, _)) => {
                let state = state.clone();
                thread::spawn(move || {
                    if let Err(e) = answer(stream, &state) {
                        eprintln!("SSH askpass request failed: {e}");
                    }
                });
            }
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => thread::sleep(POLL),
            Err(e) => {
                eprintln!("SSH askpass listener stopped: {e}");
                return;
            }
        }
    }
}

// A refused request gets an empty reply, which the helper reports to ssh as
// a failed prompt.
fn answer(mut stream: TcpStream, state: &Shared) -> io::Result<()> {
    stream.set_nonblocking(false)?;
    stream.set_read_timeout(Some(IO_WAIT))?;
    stream.set_write_timeout(Some(IO_WAIT))?;
    let mut request = Vec::new();
    (&mut stream).take(MAX_REQUEST).read_to_end(&mut request)?;
    let text = String::from_utf8_lossy(&request);
    let (sent, prompt) = text.split_once('\n').unwrap_or((&text, ""));
    if !same(sent.as_bytes(), state.token.as_bytes()) || !state.kind.accepts(prompt) {
        return Ok(());
    }
    // Claim the single answer before sending it.
    if state.served.swap(true, Ordering::SeqCst) {
        return Ok(());
    }
    stream.write_all(&state.secret.0)
}

/// Asks the parent QueryDeck process for the secret. Used by the helper mode
/// and by tests.
pub fn request(addr: &str, token: &str, prompt: &str) -> io::Result<Secret> {
    let addr: SocketAddr = addr
        .parse()
        .map_err(|_| io::Error::other("invalid askpass address"))?;
    if !addr.ip().is_loopback() {
        return Err(io::Error::other("askpass address must be loopback"));
    }
    let mut stream = TcpStream::connect_timeout(&addr, IO_WAIT)?;
    stream.set_read_timeout(Some(IO_WAIT))?;
    stream.set_write_timeout(Some(IO_WAIT))?;
    stream.write_all(format!("{token}\n{prompt}").as_bytes())?;
    stream.shutdown(std::net::Shutdown::Write)?;
    let mut secret = Vec::new();
    (&mut stream).take(MAX_SECRET).read_to_end(&mut secret)?;
    if secret.is_empty() {
        return Err(io::Error::other("askpass request refused"));
    }
    Ok(Secret(secret))
}

/// Call first in every QueryDeck executable. When ssh runs QueryDeck as its
/// askpass program this prints the secret and exits without starting the app.
pub fn run_if_requested() {
    let (Ok(addr), Ok(token)) = (std::env::var(ADDR_VAR), std::env::var(TOKEN_VAR)) else {
        return;
    };
    let prompt = std::env::args().nth(1).unwrap_or_default();
    let code = match request(&addr, &token, &prompt) {
        Ok(secret) => {
            let mut out = io::stdout().lock();
            match out
                .write_all(&secret.0)
                .and_then(|()| out.write_all(b"\n"))
                .and_then(|()| out.flush())
            {
                Ok(()) => 0,
                Err(_) => 1,
            }
        }
        Err(_) => 1,
    };
    std::process::exit(code);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn server(secret: &str, kind: Prompt) -> (Askpass, String, String) {
        let askpass = Askpass::start(Secret::new(secret.into()), kind).unwrap();
        let [(_, addr), (_, token)] = askpass.env();
        (askpass, addr, token)
    }

    #[test]
    fn releases_the_secret_once_for_the_expected_prompt() {
        let (_askpass, addr, token) = server("s3cret pass", Prompt::Password);
        let secret = request(&addr, &token, "(deploy@bastion) Password: ").unwrap();
        assert_eq!(secret.0, b"s3cret pass");
        // A repeated prompt means the secret was wrong. Never resend it.
        assert!(request(&addr, &token, "(deploy@bastion) Password: ").is_err());
    }

    #[test]
    fn refuses_wrong_tokens_and_unexpected_prompts() {
        let (_askpass, addr, token) = server("hunter2", Prompt::Passphrase);
        assert!(request(&addr, "0000", "Enter passphrase for key:").is_err());
        assert!(request(&addr, &token, "deploy@bastion's password:").is_err());
        assert!(
            request(
                &addr,
                &token,
                "Are you sure you want to continue connecting (yes/no/[fingerprint])? passphrase"
            )
            .is_err()
        );
        assert!(request(&addr, &token, "Verification code:").is_err());
        let ok = request(&addr, &token, "Enter passphrase for key '/k/id_ed25519':").unwrap();
        assert_eq!(ok.0, b"hunter2");
    }

    #[test]
    fn an_idle_connection_does_not_block_the_prompt_and_rearm_allows_one_more() {
        let (askpass, addr, token) = server("pw", Prompt::Password);
        let _idle = TcpStream::connect(&addr).unwrap();
        assert_eq!(request(&addr, &token, "Password:").unwrap().0, b"pw");
        assert!(request(&addr, &token, "Password:").is_err());
        askpass.rearm();
        assert_eq!(request(&addr, &token, "Password:").unwrap().0, b"pw");
    }

    #[test]
    fn only_loopback_addresses_are_contacted() {
        assert!(request("192.0.2.1:9", "t", "Password:").is_err());
        assert!(request("not an address", "t", "Password:").is_err());
    }

    #[test]
    fn debug_output_never_shows_the_secret() {
        let secret = Secret::new("visible?".into());
        assert_eq!(format!("{secret:?}"), "Secret(redacted)");
    }
}
