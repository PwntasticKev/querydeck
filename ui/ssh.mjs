// SSH tunnel settings for server profiles. Profiles keep only what is needed
// to reconnect: the SSH host, port, user, sign-in method, key file path and
// the host key the user confirmed. Passwords and passphrases are returned
// separately so they can never reach the page's storage.
import { absolutePath } from "./paths.mjs";

export const AUTH_METHODS = ["password", "key", "agent"];
const HOST = /^(?:[a-z0-9][\w.-]*|\[[0-9a-f:]+\])$/i;
const HOST_KEY =
  /^(?:ssh-ed25519|sk-ssh-ed25519@openssh\.com|ecdsa-sha2-nistp(?:256|384|521)|sk-ecdsa-sha2-nistp256@openssh\.com|ssh-rsa) [A-Za-z0-9+/]+={0,2}$/;
const MAX_HOST_KEY = 8192;
const UNKNOWN_HOST_KEY = "Unknown SSH host key.";

export function sshHost(value) {
  const host = value.trim();
  const bracketed =
    host.split(":").length > 2 && !host.startsWith("[") ? `[${host}]` : host;
  return HOST.test(bracketed) ? bracketed : null;
}

const validUser = (user) =>
  !!user &&
  user.length <= 128 &&
  !user.startsWith("-") &&
  !/[\s\0-\x1f]/.test(user);

const validHostKey = (key) =>
  key === "" || (key.length <= MAX_HOST_KEY && HOST_KEY.test(key));

export function sshFields(fields, onWindows) {
  const host = sshHost(fields.get("sshHost") ?? "");
  const port = Number(fields.get("sshPort"));
  const user = (fields.get("sshUser") ?? "").trim();
  const auth = fields.get("sshAuth");
  const keyPath = auth === "key" ? (fields.get("sshKey") ?? "").trim() : "";
  const hostKey = (fields.get("sshHostKey") ?? "").trim();
  const secret = auth === "agent" ? "" : (fields.get("sshSecret") ?? "");
  if (!host)
    throw new Error(
      "Enter the SSH hostname or IP address without a user, protocol or port.",
    );
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Enter an SSH port from 1 to 65535.");
  if (!validUser(user)) throw new Error("Enter the SSH user.");
  if (!AUTH_METHODS.includes(auth))
    throw new Error("Choose how to sign in to the SSH server.");
  if (auth === "password" && !secret && !fields.has("savedLogin"))
    throw new Error("Enter the SSH password.");
  if (auth === "key" && !absolutePath(keyPath, onWindows))
    throw new Error("Choose the SSH private key file using its absolute path.");
  if (!validHostKey(hostKey))
    throw new Error("The trusted SSH host key is not valid.");
  return { ssh: { host, port, user, auth, keyPath, hostKey }, secret };
}

// Same allowlist when restoring and saving. Anything else, including a
// stray password, is dropped.
export function storedSsh(record, onWindows) {
  if (!record || typeof record !== "object") return null;
  const { host, port, user, auth, keyPath, hostKey } = record;
  if (typeof host !== "string" || !sshHost(host)) return null;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (typeof user !== "string" || !validUser(user)) return null;
  if (!AUTH_METHODS.includes(auth)) return null;
  const path = typeof keyPath === "string" ? keyPath : "";
  if (auth === "key" && !absolutePath(path, onWindows)) return null;
  const key = typeof hostKey === "string" ? hostKey : "";
  if (!validHostKey(key)) return null;
  return {
    host: sshHost(host),
    port,
    user,
    auth,
    keyPath: auth === "key" ? path : "",
    hostKey: key,
  };
}

// The IPC payload. Undefined without a tunnel, so JSON omits it.
export function sshRequest(ssh, secret) {
  if (!ssh) return undefined;
  return {
    host: ssh.host,
    port: ssh.port,
    user: ssh.user,
    auth: ssh.auth,
    ...(ssh.auth === "key" ? { keyPath: ssh.keyPath } : {}),
    ...(ssh.hostKey ? { hostKey: ssh.hostKey } : {}),
    ...(ssh.auth !== "agent" && secret ? { secret } : {}),
  };
}

export const unknownHostKey = (error) =>
  typeof error?.message === "string" &&
  error.message.startsWith(UNKNOWN_HOST_KEY);

// Reads the server's host keys, strongest first. They are untrusted until the
// user compares the fingerprint and confirms.
export async function scanHostKeys(call, { host, port }) {
  const db =
    "ssh-" + Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
  try {
    const { data } = await call("sshhostkey", { db, host, port });
    const keys = (data?.keys ?? []).filter(
      (k) =>
        typeof k?.fingerprint === "string" &&
        validHostKey(`${k.type} ${k.key}`),
    );
    if (!keys.length) throw new Error("Could not read the SSH host key.");
    return keys;
  } finally {
    await call("close", { db });
  }
}

// OpenSSH's SHA256 fingerprint, for showing a key already trusted.
export async function fingerprint(hostKey) {
  if (!hostKey || !validHostKey(hostKey)) return "";
  const blob = Uint8Array.from(atob(hostKey.split(" ")[1]), (c) =>
    c.charCodeAt(0),
  );
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", blob));
  const text = btoa(String.fromCharCode(...digest)).replace(/=+$/, "");
  return "SHA256:" + text;
}

export const keyLabel = (type) =>
  ({
    "ssh-ed25519": "ED25519",
    "sk-ssh-ed25519@openssh.com": "ED25519-SK",
    "ecdsa-sha2-nistp256": "ECDSA",
    "ecdsa-sha2-nistp384": "ECDSA",
    "ecdsa-sha2-nistp521": "ECDSA",
    "sk-ecdsa-sha2-nistp256@openssh.com": "ECDSA-SK",
    "ssh-rsa": "RSA",
  })[type] ?? type;
