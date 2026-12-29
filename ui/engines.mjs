import { windows, absolutePath } from "./paths.mjs";
import { sshFields, storedSsh, sshRequest } from "./ssh.mjs";
import { projectFields } from "./projects.mjs";

// Providers share a wire protocol and editor dialect. Store UI preferences
// separately from the canonical engine so existing profiles keep working.
export const engines = [
  { name: "SQLite", engine: "SQLite" },
  { name: "PostgreSQL", engine: "PostgreSQL", port: 5432, rds: true },
  { name: "MySQL", engine: "MySQL", port: 3306, rds: true },
  { name: "MariaDB", engine: "MySQL", port: 3306, rds: true },
  { name: "CockroachDB", engine: "PostgreSQL", port: 26257 },
  {
    name: "Amazon Aurora PostgreSQL",
    engine: "PostgreSQL",
    port: 5432,
    aurora: true,
  },
  { name: "Amazon Aurora MySQL", engine: "MySQL", port: 3306, aurora: true },
];

// With an SSH tunnel the host is resolved by the SSH server, so localhost
// means the SSH server itself.
export const local = (host) =>
  /^(localhost|127\.0\.0\.1|::1|\[::1\])$/i.test(host.trim());

// Hosts whose certificates come from the RDS authorities included with the
// app. GovCloud uses others. Keep in step with `covers` in src/rds.rs.
export const amazonRds = (host) =>
  /\.rds\.amazonaws\.com$/i.test(host.trim()) &&
  !/\.us-gov-[^.]*\.rds\.amazonaws\.com$/i.test(host.trim());

function serverUrl({ engine, host, port, user, database, tls }, password) {
  const address =
    host.split(":").length > 2 && !host.startsWith("[") ? `[${host}]` : host;
  if (!/^(?:[\w.-]+|\[[0-9a-f:]+\])$/i.test(address))
    throw new Error(
      "Enter the hostname or IP address without a protocol or port.",
    );
  const scheme = engine === "MySQL" ? "mysql" : "postgresql";
  const credentials = [user, password].map(encodeURIComponent).join(":");
  return `${scheme}://${credentials}@${address}:${port}/${encodeURIComponent(database)}?sslmode=${tls ? "require" : "disable"}`;
}

export { windows };

// The address of a saved profile, without a password. Rust adds the saved
// one, so it never passes through the page.
export function savedUrl(profile) {
  if (profile.engine === "SQLite") return profile.path;
  return serverUrl(profile, "");
}

export function connection(fields, provider, id, rds, onWindows = windows) {
  const { engine, name: providerName } = provider;
  const base = {
    ...(id ? { id } : {}),
    engine,
    provider: providerName,
    ...projectFields({
      project: fields.get("project"),
      environment: fields.get("environment"),
    }),
    ...(fields.has("readOnly") ? { readOnly: true } : {}),
  };
  const name = fields.get("name").trim();
  if (engine === "SQLite") {
    const path = fields.get("path");
    if (path !== ":memory:" && !absolutePath(path, onWindows))
      throw new Error("Choose an SQLite file or enter its absolute path.");
    const fallback =
      path === ":memory:"
        ? "Temporary database"
        : path.split(onWindows ? /[\\/]/ : "/").at(-1);
    return { profile: { ...base, name: name || fallback, path }, url: path };
  }
  const host = fields.get("host").trim();
  const user = fields.get("user").trim();
  const database = fields.get("database").trim();
  const port = Number(fields.get("port"));
  const tls = rds || !local(host) || fields.has("tls");
  const ca = tls ? fields.get("ca")?.trim() || "" : "";
  if (!database || !user) throw new Error("Enter a database and user.");
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Enter a port from 1 to 65535.");
  if (ca && !absolutePath(ca, onWindows))
    throw new Error("Choose a PEM file using its absolute path.");
  const tunnel = fields.has("ssh") ? sshFields(fields, onWindows) : null;
  if (tunnel && engine === "MySQL" && tls && !ca && !amazonRds(host))
    throw new Error(
      "MySQL through SSH needs the server's CA certificate for TLS. Choose it, or turn off TLS for a database on the SSH server itself.",
    );
  const profile = {
    ...base,
    name: name || `${database} @ ${host}`,
    host,
    port,
    user,
    database,
    tls,
    ca,
    rds,
    ...(tunnel ? { ssh: tunnel.ssh } : {}),
  };
  return {
    profile,
    url: serverUrl(profile, fields.get("password")),
    secret: tunnel?.secret ?? "",
  };
}

export async function testConnection(call, { profile, url, secret }, login) {
  const db =
    "test-" + Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
  try {
    const { data, ms } = await call("test", {
      db,
      url,
      ca: profile.ca,
      ssh: sshRequest(profile.ssh, secret),
      readOnly: !!profile.readOnly,
      login,
    });
    if (typeof data?.version !== "string" || !Number.isFinite(ms))
      throw new Error("Test returned an unexpected response.");
    return `${data.version} · ${Math.max(1, Math.round(ms))} ms`;
  } finally {
    await call("close", { db });
  }
}

// Use the same allowlist when restoring and saving. Live session state never
// belongs in storage, even when an older profile contains extra properties.
function storedProfile(record) {
  const {
    id,
    name,
    engine,
    provider,
    path,
    host,
    port,
    user,
    database,
    tls,
    ca,
    rds,
    ssh,
    readOnly,
    savedLogin,
  } = record;
  if (
    ![id, name].every((value) => typeof value === "string" && value.trim()) ||
    id === "sample"
  )
    return null;
  if (
    !engines.some(
      (item) => item.engine === engine && item.name === (provider || engine),
    )
  )
    return null;
  const base = {
    id,
    name,
    engine,
    ...(provider ? { provider } : {}),
    ...projectFields(record),
    // Stored only when on, so older profiles load unchanged and writable.
    ...(readOnly === true && path !== ":memory:" ? { readOnly } : {}),
  };
  if (engine === "SQLite") {
    if (
      typeof path !== "string" ||
      (path !== ":memory:" && !absolutePath(path, windows))
    )
      return null;
    return { ...base, path };
  }
  if (
    ![host, user, database].every(
      (value) => typeof value === "string" && value.trim(),
    )
  )
    return null;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (ca != null && typeof ca !== "string") return null;
  const tunnel = ssh == null ? null : storedSsh(ssh, windows);
  if (ssh != null && !tunnel) return null;
  return {
    ...base,
    host,
    port,
    user,
    database,
    tls: tls !== false || !local(host) || !!rds,
    ca: ca ?? "",
    rds: !!rds,
    ...(tunnel ? { ssh: tunnel } : {}),
    // Whether the system's password store has a login, never the login. False
    // means the user chose not to save it.
    ...(typeof savedLogin === "boolean" ? { savedLogin } : {}),
  };
}

export function storedProfiles(records) {
  if (!Array.isArray(records)) return [];
  const profiles = new Map();
  for (const record of records) {
    if (!record || typeof record !== "object") continue;
    const profile = storedProfile(record);
    if (profile && !profiles.has(profile.id)) profiles.set(profile.id, profile);
  }
  return Array.from(profiles.values());
}
