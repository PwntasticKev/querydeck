import React, { useRef, useState } from "react";
import { CheckCircle2, Cloud, Info, Plug, ShieldCheck, X } from "lucide-react";
import { EngineLogo } from "./Brand";
import { Icon, useBackdrop } from "./shared";
import {
  windows,
  amazonRds,
  engines,
  connection,
  local,
  testConnection,
} from "./engines.mjs";
import { FileLine } from "./FileLine";
import { ProjectFields } from "./ProjectDialogs";
import { HostKeyTrust, SshFields } from "./SshFields";
import { scanHostKeys, sshHost, unknownHostKey } from "./ssh.mjs";
import "./connect.css";
import { contained } from "./Boundary";

// Normalized like the stored profile, so "::1" and "[::1]" are one host.
const target = (host, port) =>
  `${sshHost(String(host ?? "")) ?? ""}:${Number(port)}`;

function showDialog(node) {
  if (node && !node.open) node.showModal();
}

function EngineSelector({ provider, select, disabled }) {
  return (
    <>
      <div className="providers" role="group" aria-label="Available engines">
        {engines.map((item) => (
          <button
            type="button"
            key={item.name}
            aria-label={item.name}
            aria-pressed={provider === item}
            onClick={() => select(item)}
            disabled={disabled}
          >
            <EngineLogo name={item.name} size={19} />
            {item.name.replace("Amazon ", "")}
          </button>
        ))}
      </div>
      <div className="mobile-provider">
        <EngineLogo name={provider.name} size={22} />
        <select
          aria-label="Database engine"
          value={provider.name}
          disabled={disabled}
          onChange={(event) =>
            select(engines.find((item) => item.name === event.target.value))
          }
        >
          {engines.map((item) => (
            <option key={item.name}>{item.name}</option>
          ))}
        </select>
      </div>
    </>
  );
}

function ReadOnlyField({ initial, note }) {
  return (
    <div className="read-only-field">
      <label className="tls">
        <input
          type="checkbox"
          name="readOnly"
          defaultChecked={initial?.readOnly === true}
        />
        Read only
      </label>
      <small>{note}</small>
    </div>
  );
}

function SQLiteFields({ initial, ...picker }) {
  const [memory, setMemory] = useState(initial?.path === ":memory:");
  return (
    <>
      <div className="connect-mode" role="group" aria-label="Storage">
        <button
          type="button"
          aria-pressed={!memory}
          onClick={() => {
            setMemory(false);
            picker.clear();
          }}
        >
          Local file
        </button>
        <button
          type="button"
          aria-pressed={memory}
          onClick={() => {
            setMemory(true);
            picker.clear();
          }}
        >
          In memory
        </button>
      </div>
      {memory ? (
        <>
          <input type="hidden" name="path" value=":memory:" />
          <small>
            Start with an empty database. Disconnecting or quitting QueryDeck
            discards all its data.
          </small>
        </>
      ) : (
        <>
          <FileLine
            name="path"
            label="Database file"
            placeholder={
              windows ? "C:\\Data\\database.sqlite" : "/path/to/database.sqlite"
            }
            initial={initial?.path === ":memory:" ? "" : initial?.path}
            {...picker}
          />
          <small>
            {initial
              ? "Choose an existing database. Missing files won’t be recreated."
              : "Choose a database or enter a new path. Only Connect creates a file."}
          </small>
          <ReadOnlyField
            initial={initial}
            note="Opens the file without write access. The file must exist."
          />
        </>
      )}
    </>
  );
}

function ServerFields({ provider, initial, rds, tunnel, ...picker }) {
  const [host, setHost] = useState(initial?.host ?? (rds ? "" : "localhost"));
  const [tls, setTls] = useState(initial?.tls ?? true);
  const required = rds || !local(host);
  const amazon = amazonRds(host);
  const saved = initial?.savedLogin === true;
  return (
    <>
      <div className="host-row">
        <label>
          {rds ? "Endpoint" : "Host"}
          <input
            required
            name="host"
            value={host}
            onChange={(e) => setHost(e.target.value)}
            placeholder={rds ? "db.x.us-east-1.rds.amazonaws.com" : "localhost"}
          />
        </label>
        <label>
          Port
          <input
            required
            name="port"
            type="number"
            min="1"
            max="65535"
            defaultValue={initial?.port ?? provider.port}
          />
        </label>
      </div>
      <div className="credentials-row">
        <label>
          Database
          <input
            required
            name="database"
            defaultValue={initial?.database}
            placeholder="Database name"
          />
        </label>
        <label>
          User
          <input
            required
            name="user"
            defaultValue={initial?.user}
            placeholder="Username"
          />
        </label>
      </div>
      <label>
        Password
        <input
          type="password"
          name="password"
          autoComplete="off"
          placeholder={saved ? "Saved" : ""}
        />
      </label>
      <label className="tls">
        <input
          type="checkbox"
          name="remember"
          defaultChecked={initial?.savedLogin !== false}
        />
        Save password in {windows ? "Credential Manager" : "Keychain"}
      </label>
      {required ? (
        <div className="tls-note">
          <ShieldCheck size={15} />
          Verified TLS required
        </div>
      ) : (
        <label className="tls">
          <input
            type="checkbox"
            name="tls"
            checked={tls}
            onChange={(e) => setTls(e.target.checked)}
          />
          Require TLS
        </label>
      )}
      {(required || tls) && (
        <FileLine
          name="ca"
          label="CA certificate (optional)"
          placeholder={
            amazon ? "Amazon RDS certificates included" : "System trust store"
          }
          initial={initial?.ca}
          {...picker}
        />
      )}
      {rds && (
        <small>
          Use the AWS endpoint hostname. Amazon’s RDS certificates are included.
          For a private endpoint, connect through an SSH server in the same
          network.
        </small>
      )}
      <SshFields
        initial={initial?.ssh}
        saved={saved}
        {...tunnel}
        amazon={amazon}
        mysqlTls={provider.engine === "MySQL" && (required || tls)}
        picker={picker}
      />
      <ReadOnlyField
        initial={initial}
        note="Refuses changes and asks the server for read only transactions. Guards against mistakes. For protection, use a database role that cannot write."
      />
    </>
  );
}

function Details({ provider, initial, rds, setRds, picker, tunnel }) {
  const file = provider.engine === "SQLite";
  const same = initial && Boolean(initial.rds) === rds ? initial : null;
  return (
    <div className="connection-details">
      <div className="provider-title">
        <EngineLogo name={provider.name} size={24} />
        {provider.name}
      </div>
      {file || provider.engine === provider.name ? null : (
        <small>
          Uses the {provider.engine} driver. Features depend on server
          compatibility.
        </small>
      )}
      <label>
        Connection name
        <input
          name="name"
          defaultValue={initial?.name}
          placeholder={file ? "Use filename" : "Use database and host"}
        />
      </label>
      {provider.rds && (
        <div className="connect-mode" role="group" aria-label="Server location">
          <button
            type="button"
            aria-pressed={!rds}
            onClick={() => setRds(false)}
          >
            <Plug size={14} />
            Direct
          </button>
          <button type="button" aria-pressed={rds} onClick={() => setRds(true)}>
            <Cloud size={15} />
            Amazon RDS
          </button>
        </div>
      )}
      {file ? (
        <SQLiteFields initial={initial} {...picker} />
      ) : (
        <ServerFields
          key={String(rds)}
          provider={provider}
          initial={same}
          rds={rds}
          tunnel={tunnel}
          {...picker}
        />
      )}
    </div>
  );
}

// With onSave the dialog edits a saved, disconnected profile: it validates
// the details and stores them without opening a session.
function ConnectDialog({
  initial,
  failure = "",
  onClose,
  onConnect,
  onSave,
  call,
  projects = [],
  project = "",
}) {
  const editing = !!onSave && !!initial;
  const [provider, choose] = useState(
    engines.find(
      (item) => item.name === (initial?.provider || initial?.engine),
    ) ?? engines[0],
  );
  const [rds, cloud] = useState(Boolean(provider.aurora || initial?.rds));
  const [busy, wait] = useState("");
  const [error, fail] = useState(failure);
  const [status, report] = useState("");
  // The confirmed host key belongs to one SSH host and port.
  const [pin, setPin] = useState(() => ({
    key: initial?.ssh?.hostKey ?? "",
    target: initial?.ssh ? target(initial.ssh.host, initial.ssh.port) : "",
  }));
  const [trust, setTrust] = useState(null);
  const form = useRef(null);
  function clear() {
    report("");
    fail("");
    setTrust(null);
  }
  function select(next) {
    clear();
    choose(next);
    cloud(Boolean(next.aurora));
  }
  async function run(action, hostKey = pin) {
    const fields = new FormData(form.current);
    clear();
    wait(action);
    const remember = fields.has("remember");
    // Rust fills in a password left blank here, if one is saved.
    if (initial?.savedLogin) fields.set("savedLogin", "1");
    let config;
    try {
      const current = target(fields.get("sshHost"), fields.get("sshPort"));
      fields.set("sshHostKey", hostKey.target === current ? hostKey.key : "");
      config = connection(fields, provider, initial?.id, rds);
      if (action === "test") {
        const login = initial?.savedLogin ? { id: initial.id } : undefined;
        report(await testConnection(call, config, login));
      } else if (action === "save") await onSave(config, remember);
      else await onConnect(config.profile, config.url, config.secret, remember);
    } catch (e) {
      const ssh = config?.profile.ssh;
      if (action !== "save" && ssh && unknownHostKey(e)) {
        try {
          const [key] = await scanHostKeys(call, ssh);
          setTrust({ key, action, host: ssh.host, port: ssh.port });
        } catch (scan) {
          fail(scan.message ?? String(scan));
        }
      } else fail(e.message ?? String(e));
    } finally {
      wait("");
    }
  }
  function submit(event) {
    event.preventDefault();
    if (busy) return;
    const test = event.nativeEvent.submitter?.value === "test";
    run(test ? "test" : editing ? "save" : "open");
  }
  function trustKey() {
    const next = {
      key: `${trust.key.type} ${trust.key.key}`,
      target: target(trust.host, trust.port),
    };
    setPin(next);
    run(trust.action, next);
  }
  return (
    <dialog
      className="connect"
      ref={showDialog}
      {...useBackdrop(() => {
        if (!busy) onClose();
      })}
      aria-labelledby="connect-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <form ref={form} onSubmit={submit} autoComplete="off" onChange={clear}>
        <header>
          <span id="connect-title">
            {editing
              ? "Edit connection"
              : initial
                ? "Reconnect"
                : "New connection"}
          </span>
          <Icon label="Close" glyph={X} disabled={!!busy} onClick={onClose} />
        </header>
        <fieldset disabled={!!busy} className="connect-body">
          <EngineSelector
            provider={provider}
            select={select}
            disabled={!!initial || !!busy}
          />
          <div className="details-column">
            <Details
              key={provider.name}
              provider={provider}
              initial={initial}
              rds={rds}
              setRds={(value) => {
                clear();
                cloud(value);
              }}
              picker={{ pick: call, onError: fail, clear }}
              tunnel={{
                hostKey: pin.key,
                forget: () => {
                  clear();
                  setPin({ key: "", target: "" });
                },
              }}
            />
            <ProjectFields
              projects={projects}
              project={initial ? (initial.project ?? "") : project}
              environment={initial?.environment ?? ""}
            />
          </div>
        </fieldset>
        {editing && initial.savedLogin && (
          <p className="edit-note">
            <Info size={15} aria-hidden="true" />
            Leave the password blank to keep the saved one.
          </p>
        )}
        {trust && (
          <HostKeyTrust
            trust={trust}
            busy={!!busy}
            onTrust={trustKey}
            onCancel={clear}
          />
        )}
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        {status && (
          <div className="tested" role="status">
            <CheckCircle2 size={16} />
            Connection successful · {status}
          </div>
        )}
        <footer>
          <button type="submit" value="test" disabled={!!busy}>
            <Plug size={15} />
            {busy === "test" ? "Testing…" : "Test connection"}
          </button>
          <div className="spacer" />
          <button type="button" disabled={!!busy} onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            value="open"
            className="primary"
            disabled={!!busy}
          >
            {editing
              ? busy === "save"
                ? "Saving…"
                : "Save"
              : busy === "open"
                ? "Connecting…"
                : "Connect"}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
export default contained(ConnectDialog, "dialog");
