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

export const local = (host) =>
  /^(localhost|127\.0\.0\.1|::1|\[::1\])$/i.test(host.trim());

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

export const windows = /^win/i.test(globalThis.navigator?.platform ?? "");

function absolutePath(path, onWindows) {
  if (!path || path.includes("\0")) return false;
  if (!onWindows) return path.startsWith("/");
  const normalized = path.replaceAll("\\", "/");
  // Accept drive roots and UNC shares. Exclude device namespaces and
  // paths whose interpretation depends on the current drive or directory.
  return (
    /^[a-z]:\//i.test(normalized) ||
    /^\/\/(?![.?]\/)[^/]+\/[^/]+\/.+/.test(normalized)
  );
}

export function connection(fields, provider, id, rds, onWindows = windows) {
  const { engine, name: providerName } = provider;
  const base = { ...(id ? { id } : {}), engine, provider: providerName };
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
  };
  return { profile, url: serverUrl(profile, fields.get("password")) };
}

export async function testConnection(call, { profile, url }) {
  const db =
    "test-" + Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
  try {
    const { data, ms } = await call("test", { db, url, ca: profile.ca });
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
  const base = { id, name, engine, ...(provider ? { provider } : {}) };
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
  return {
    ...base,
    host,
    port,
    user,
    database,
    tls: tls !== false || !local(host) || !!rds,
    ca: ca ?? "",
    rds: !!rds,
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
