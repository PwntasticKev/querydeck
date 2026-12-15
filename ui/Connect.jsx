import React, { useState } from "react";
import {
  CheckCircle2,
  Cloud,
  FolderOpen,
  Info,
  Plug,
  ShieldCheck,
  X,
} from "lucide-react";
import { EngineLogo } from "./Brand";
import { Icon, useBackdrop } from "./shared";
import {
  windows,
  engines,
  connection,
  local,
  testConnection,
} from "./engines.mjs";
import "./connect.css";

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

function FileLine({ name, label, placeholder, initial, pick, onError, clear }) {
  const [value, set] = useState(initial ?? "");
  async function browse() {
    clear();
    try {
      const { data } = await pick("pick");
      if (data) set(data);
    } catch (e) {
      onError(e.message);
    }
  }
  return (
    <div>
      <label htmlFor={"connect-" + name}>{label}</label>
      <div className="file-line">
        <input
          id={"connect-" + name}
          required={name === "path"}
          name={name}
          value={value}
          onChange={(e) => set(e.target.value)}
          placeholder={placeholder}
        />
        <Icon
          label={name === "ca" ? "Choose certificate" : "Choose file"}
          glyph={FolderOpen}
          onClick={browse}
        />
      </div>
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
        </>
      )}
    </>
  );
}

function ServerFields({ provider, initial, rds, ...picker }) {
  const [host, setHost] = useState(initial?.host ?? (rds ? "" : "localhost"));
  const [tls, setTls] = useState(initial?.tls ?? true);
  const required = rds || !local(host);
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
          placeholder="Not saved with the profile"
        />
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
          placeholder="System trust store"
          initial={initial?.ca}
          {...picker}
        />
      )}
      {rds && (
        <small>
          Use the AWS endpoint hostname. Choose the RDS CA bundle in PEM format
          if needed. Private endpoints require network access from this Mac.
        </small>
      )}
    </>
  );
}

function Details({ provider, initial, rds, setRds, picker }) {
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
          {...picker}
        />
      )}
    </div>
  );
}

// With onSave the dialog edits a saved, disconnected profile: it validates
// the details and stores them without opening a session or keeping the
// password, which is used only by Test connection.
export default function Connect({ initial, onClose, onConnect, onSave, call }) {
  const editing = !!onSave && !!initial;
  const [provider, choose] = useState(
    engines.find(
      (item) => item.name === (initial?.provider || initial?.engine),
    ) ?? engines[0],
  );
  const [rds, cloud] = useState(Boolean(provider.aurora || initial?.rds));
  const [busy, wait] = useState("");
  const [error, fail] = useState("");
  const [status, report] = useState("");
  function clear() {
    report("");
    fail("");
  }
  function select(next) {
    clear();
    choose(next);
    cloud(Boolean(next.aurora));
  }
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    const test = event.nativeEvent.submitter?.value === "test";
    const fields = new FormData(event.currentTarget);
    clear();
    wait(test ? "test" : editing ? "save" : "open");
    try {
      const config = connection(fields, provider, initial?.id, rds);
      if (test) report(await testConnection(call, config));
      else if (editing) await onSave(config.profile);
      else await onConnect(config.profile, config.url);
    } catch (e) {
      fail(e.message ?? String(e));
    } finally {
      wait("");
    }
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
      <form onSubmit={submit} autoComplete="off" onChange={clear}>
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
          />
        </fieldset>
        {editing && (
          <p className="edit-note">
            <Info size={15} aria-hidden="true" />
            Changes are saved without connecting. Passwords are never saved.
          </p>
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
