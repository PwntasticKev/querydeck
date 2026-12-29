import React, { useEffect, useState } from "react";
import {
  FileKey,
  Fingerprint,
  KeyRound,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { FileLine } from "./FileLine";
import { Icon } from "./shared";
import { windows } from "./paths.mjs";
import { fingerprint, keyLabel } from "./ssh.mjs";

const methods = [
  { auth: "password", label: "Password", glyph: KeyRound },
  { auth: "key", label: "Key file", glyph: FileKey },
  { auth: "agent", label: "SSH agent", glyph: Fingerprint },
];

function TrustedKey({ hostKey, forget }) {
  const [print, setPrint] = useState("");
  useEffect(() => {
    let live = true;
    fingerprint(hostKey)
      .then((value) => live && setPrint(value))
      .catch(() => live && setPrint(""));
    return () => {
      live = false;
    };
  }, [hostKey]);
  if (!hostKey)
    return (
      <small>
        The host key must match your known_hosts file. A new key asks for your
        confirmation first.
      </small>
    );
  return (
    <div className="host-key">
      <ShieldCheck size={15} aria-hidden="true" />
      <span>
        Trusted host key <code>{print}</code>
      </span>
      <Icon label="Forget trusted host key" glyph={Trash2} onClick={forget} />
    </div>
  );
}

// Fields for the SSH server in front of the database. The password or key
// passphrase is submitted with the form and never stored.
export function SshFields({
  initial,
  hostKey,
  forget,
  mysqlTls,
  amazon,
  picker,
  saved,
}) {
  const [on, setOn] = useState(!!initial);
  const [auth, setAuth] = useState(initial?.auth ?? "password");
  return (
    <section className="ssh" aria-label="SSH tunnel">
      <label className="tls">
        <input
          type="checkbox"
          name="ssh"
          checked={on}
          onChange={(e) => {
            setOn(e.target.checked);
            picker.clear();
          }}
        />
        Connect through SSH
      </label>
      {on && (
        <>
          <div className="host-row">
            <label>
              SSH host
              <input
                required
                name="sshHost"
                defaultValue={initial?.host}
                placeholder="bastion.example.com"
              />
            </label>
            <label>
              Port
              <input
                required
                name="sshPort"
                type="number"
                min="1"
                max="65535"
                defaultValue={initial?.port ?? 22}
              />
            </label>
          </div>
          <label>
            SSH user
            <input
              required
              name="sshUser"
              defaultValue={initial?.user}
              placeholder="Username"
            />
          </label>
          <input type="hidden" name="sshAuth" value={auth} />
          <div className="connect-mode" role="group" aria-label="SSH sign-in">
            {methods.map(({ auth: value, label, glyph: Glyph }) => (
              <button
                key={value}
                type="button"
                aria-pressed={auth === value}
                onClick={() => {
                  setAuth(value);
                  picker.clear();
                }}
              >
                <Glyph size={14} aria-hidden="true" />
                {label}
              </button>
            ))}
          </div>
          {auth === "password" && (
            <label>
              SSH password
              <input
                type="password"
                name="sshSecret"
                autoComplete="off"
                placeholder={saved ? "Saved" : ""}
              />
            </label>
          )}
          {auth === "key" && (
            <>
              <FileLine
                name="sshKey"
                label="Private key"
                placeholder={
                  windows
                    ? "C:\\Users\\you\\.ssh\\id_ed25519"
                    : "/Users/you/.ssh/id_ed25519"
                }
                initial={initial?.keyPath}
                {...picker}
              />
              <label>
                Key passphrase (optional)
                <input
                  type="password"
                  name="sshSecret"
                  autoComplete="off"
                  placeholder={saved ? "Saved, if you entered one" : ""}
                />
              </label>
            </>
          )}
          {auth === "agent" && (
            <small>
              Uses keys from your SSH agent and your default key files.
            </small>
          )}
          <input type="hidden" name="sshHostKey" value={hostKey} />
          <TrustedKey hostKey={hostKey} forget={forget} />
          <small>
            Enter the database host as the SSH server reaches it. Localhost
            means the SSH server itself.
          </small>
          {mysqlTls && (
            <small>
              {amazon
                ? "Through SSH, MySQL checks that the certificate comes from Amazon RDS but not its host name, so another RDS server’s certificate is also accepted."
                : "Through SSH, MySQL TLS needs the server’s CA certificate. The certificate chain is checked but its host name is not, so any certificate from that CA is accepted."}
            </small>
          )}
        </>
      )}
    </section>
  );
}

// Shown when the SSH server presents a key that is neither in known_hosts
// nor trusted in the profile. Nothing is trusted until the user confirms.
export function HostKeyTrust({ trust, busy, onTrust, onCancel }) {
  const { key, host, port, action } = trust;
  return (
    <div className="trust" role="group" aria-labelledby="trust-title">
      <div id="trust-title" className="trust-title">
        <ShieldAlert size={16} aria-hidden="true" />
        New SSH host key for {host}
        {port === 22 ? "" : ":" + port}
      </div>
      <p>
        Compare this fingerprint with the one from your server administrator.
        Trust it only if they match.
      </p>
      <code className="fingerprint">
        {keyLabel(key.type)} · {key.fingerprint}
      </code>
      <div className="trust-actions">
        <button type="button" disabled={busy} onClick={onCancel}>
          Don’t trust
        </button>
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={onTrust}
        >
          {action === "test" ? "Trust and test" : "Trust and connect"}
        </button>
      </div>
    </div>
  );
}
