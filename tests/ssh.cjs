// SSH tunnel profile handling. No network, no real keys or passwords: the
// host keys below are synthetic blobs and every IPC call is a stub.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const engines = () => import("../ui/engines.mjs");
const ssh = () => import("../ui/ssh.mjs");
const navigation = () => import("../ui/navigation.mjs");

const SECRET = "not-a-real-ssh-password";

function hostKey(type = "ssh-ed25519", fill = 7) {
  const name = Buffer.from(type);
  const len = (n) => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    return b;
  };
  const blob = Buffer.concat([
    len(name.length),
    name,
    len(32),
    Buffer.alloc(32, fill),
  ]);
  return { text: `${type} ${blob.toString("base64")}`, blob };
}

function fields(extra = {}) {
  return new URLSearchParams({
    name: "",
    user: "demo",
    host: "db.internal",
    database: "orders",
    password: "db-dummy",
    port: "5432",
    ca: "",
    ssh: "on",
    sshHost: "bastion.example.invalid",
    sshPort: "2222",
    sshUser: "deploy",
    sshAuth: "password",
    sshSecret: SECRET,
    sshHostKey: "",
    ...extra,
  });
}

const postgres = { name: "PostgreSQL", engine: "PostgreSQL", port: 5432 };
const mysql = { name: "MySQL", engine: "MySQL", port: 3306 };

test("the SSH password is returned separately and never stored", async () => {
  const { connection, storedProfiles } = await engines();
  const { profile, secret } = connection(
    fields(),
    postgres,
    "db-1",
    false,
    false,
  );
  assert.equal(secret, SECRET);
  assert.deepEqual(profile.ssh, {
    host: "bastion.example.invalid",
    port: 2222,
    user: "deploy",
    auth: "password",
    keyPath: "",
    hostKey: "",
  });
  assert.ok(!JSON.stringify(profile).includes(SECRET));
  const [restored] = storedProfiles([
    { ...profile, ssh: { ...profile.ssh, secret: SECRET } },
  ]);
  assert.deepEqual(restored.ssh, profile.ssh);
  assert.ok(!JSON.stringify(restored).includes(SECRET));
});

test("the database host keeps its TLS rule relative to the SSH server", async () => {
  const { connection } = await engines();
  const remote = connection(fields(), postgres, null, false, false);
  assert.equal(remote.profile.tls, true);
  const onBastion = fields({ host: "localhost" });
  const local = connection(onBastion, postgres, null, false, false);
  assert.equal(local.profile.tls, false);
  assert.equal(new URL(local.url).searchParams.get("sslmode"), "disable");
});

test("MySQL through SSH needs a CA certificate for TLS", async () => {
  const { connection } = await engines();
  const input = fields({ port: "3306" });
  assert.throws(
    () => connection(input, mysql, null, false, false),
    /CA certificate/,
  );
  input.set("ca", "/certs/rds.pem");
  assert.equal(
    connection(input, mysql, null, false, false).profile.ssh.auth,
    "password",
  );
  const local = fields({ port: "3306", host: "127.0.0.1" });
  assert.equal(connection(local, mysql, null, false, false).profile.tls, false);
});

test("RDS hosts through SSH use the included certificates", async () => {
  const { amazonRds, connection } = await engines();
  const host = "main.c0example.us-east-1.rds.amazonaws.com";
  const input = fields({ port: "3306", host });
  const { profile } = connection(input, mysql, null, false, false);
  assert.equal(profile.tls, true);
  assert.equal(profile.ca, "");
  assert.ok(amazonRds(` ${host.toUpperCase()} `));
  for (const other of [
    "x.us-east-1.rds.amazonaws.com.example.com",
    "x.evilrds.amazonaws.com",
    "x.us-gov-west-1.rds.amazonaws.com",
    "x.rds.cn-north-1.amazonaws.com.cn",
  ])
    assert.equal(amazonRds(other), false, other);
});

test("SSH fields reject option injection and incomplete sign-in", async () => {
  const { connection } = await engines();
  const make = (extra) => () =>
    connection(fields(extra), postgres, null, false, false);
  assert.throws(make({ sshHost: "-oProxyCommand=touch" }), /SSH hostname/);
  assert.throws(make({ sshHost: "deploy@bastion" }), /SSH hostname/);
  assert.throws(make({ sshPort: "0" }), /SSH port/);
  assert.throws(make({ sshUser: "-oX" }), /SSH user/);
  assert.throws(make({ sshAuth: "rhosts" }), /sign in/);
  assert.throws(make({ sshSecret: "" }), /SSH password/);
  assert.throws(make({ sshAuth: "key", sshKey: "id_ed25519" }), /absolute/);
  assert.throws(
    make({ sshHostKey: "@cert-authority * ssh-ed25519 AAAA" }),
    /host key/,
  );
  const v6 = connection(
    fields({ sshHost: "fe80::1" }),
    postgres,
    null,
    false,
    false,
  );
  assert.equal(v6.profile.ssh.host, "[fe80::1]");
});

test("agent sign-in never sends a secret and key sign-in keeps the path", async () => {
  const { connection } = await engines();
  const { sshRequest } = await ssh();
  const agent = connection(
    fields({ sshAuth: "agent" }),
    postgres,
    null,
    false,
    false,
  );
  assert.equal(agent.secret, "");
  assert.equal(sshRequest(agent.profile.ssh, SECRET).secret, undefined);
  const key = connection(
    fields({ sshAuth: "key", sshKey: "/keys/id_ed25519", sshSecret: "" }),
    postgres,
    null,
    false,
    false,
  );
  assert.deepEqual(sshRequest(key.profile.ssh, ""), {
    host: "bastion.example.invalid",
    port: 2222,
    user: "deploy",
    auth: "key",
    keyPath: "/keys/id_ed25519",
  });
  assert.equal(sshRequest(undefined, SECRET), undefined);
});

test("restoring drops malformed tunnels instead of weakening them", async () => {
  const { storedProfiles } = await engines();
  const base = {
    id: "db-1",
    name: "Orders",
    engine: "PostgreSQL",
    provider: "PostgreSQL",
    host: "db.internal",
    port: 5432,
    user: "demo",
    database: "orders",
    tls: true,
  };
  const good = { host: "bastion", port: 22, user: "deploy", auth: "agent" };
  assert.equal(storedProfiles([{ ...base, ssh: good }])[0].ssh.host, "bastion");
  for (const bad of [
    { ...good, host: "-oProxyCommand=x" },
    { ...good, auth: "none" },
    { ...good, auth: "key", keyPath: "relative" },
    { ...good, hostKey: "ssh-ed25519 AAAA\nevil ssh-ed25519 AAAA" },
    "bastion",
  ])
    assert.deepEqual(
      storedProfiles([{ ...base, ssh: bad }]),
      [],
      JSON.stringify(bad),
    );
  assert.equal(storedProfiles([base])[0].ssh, undefined);
});

test("fingerprints match OpenSSH SHA256 format", async () => {
  const { fingerprint } = await ssh();
  const { text, blob } = hostKey();
  const expected =
    "SHA256:" +
    createHash("sha256").update(blob).digest("base64").replace(/=+$/, "");
  assert.equal(await fingerprint(text), expected);
  assert.equal(await fingerprint("ssh-ed25519 not base64!"), "");
});

test("host key scans close their worker and drop malformed keys", async () => {
  const { scanHostKeys, unknownHostKey } = await ssh();
  const calls = [];
  const good = hostKey();
  const [type, key] = good.text.split(" ");
  const keys = await scanHostKeys(
    async (op, args) => {
      calls.push([op, args]);
      if (op === "close") return {};
      return {
        data: {
          keys: [
            { type: "ssh-ed25519", key: "AAAA\nbad", fingerprint: "SHA256:x" },
            { type, key, fingerprint: "SHA256:y" },
          ],
        },
      };
    },
    { host: "bastion", port: 22 },
  );
  assert.deepEqual(
    keys.map((k) => k.fingerprint),
    ["SHA256:y"],
  );
  assert.deepEqual(
    calls.map(([op]) => op),
    ["sshhostkey", "close"],
  );
  assert.equal(calls[0][1].db, calls[1][1].db);
  await assert.rejects(
    scanHostKeys(
      async (op) => {
        if (op === "close") return {};
        throw new Error("Could not read the SSH host key.");
      },
      { host: "bastion", port: 22 },
    ),
    /host key/,
  );
  assert.ok(unknownHostKey(new Error("Unknown SSH host key. Compare...")));
  assert.ok(!unknownHostKey(new Error("The SSH host key does not match")));
});

test("a different SSH server is a different destination", async () => {
  const { identity, address } = await navigation();
  const p = {
    id: "db-1",
    engine: "PostgreSQL",
    user: "u",
    host: "localhost",
    port: 5432,
    database: "d",
  };
  const a = { ...p, ssh: { host: "bastion-a", port: 22, user: "deploy" } };
  const b = { ...p, ssh: { host: "bastion-b", port: 22, user: "deploy" } };
  assert.notEqual(identity(a), identity(b));
  assert.notEqual(identity(a), identity(p));
  assert.equal(
    identity(p),
    JSON.stringify([
      "db-1",
      "PostgreSQL",
      undefined,
      "u",
      "localhost",
      5432,
      "d",
    ]),
  );
  assert.match(address(a), /via SSH bastion-a$/);
});

test("IPv6 SSH hosts normalize the same with or without brackets", async () => {
  const { sshHost } = await ssh();
  assert.equal(sshHost("::1"), "[::1]");
  assert.equal(sshHost(" [::1] "), "[::1]");
  assert.equal(sshHost("bastion"), "bastion");
  assert.equal(sshHost("-oX"), null);
});
