import React, { useEffect, useState } from "react";
import { Check } from "lucide-react";
import { Modal } from "./shared";
import { call } from "./ipc";
import { schemaWord, switchNotes } from "./schemaSwitch.mjs";
import "./schemaPicker.css";
import { contained } from "./Boundary";

// Lists the schemas or databases the session can use and switches the
// whole session, so every tab on the connection follows.
// The profile can be removed while the dialog is open.
function SchemaPickerDialog(props) {
  return props.profile ? <Picker {...props} /> : null;
}

function Picker({ profile, tabs, close, switched }) {
  const mine = tabs.filter((t) => t.db === profile.id);
  const tableTabs = mine.filter((t) => t.table).length;
  const busy = mine.some((t) => t.busy);
  const word = schemaWord(profile.engine);
  const [list, setList] = useState(null);
  const [filter, setFilter] = useState("");
  const [pending, setPending] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    call("schemas", { db: profile.id }).then(
      ({ data }) => live && setList(data),
      (e) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [profile.id]);
  async function choose(name) {
    if (pending || busy || name === list.current) return;
    setPending(name);
    setError("");
    try {
      await call("useschema", { db: profile.id, name });
      close();
      await switched(profile.id);
    } catch (e) {
      setError(e.message);
      setPending(null);
    }
  }
  const needle = filter.trim().toLowerCase();
  const names = list?.names.filter((n) => n.toLowerCase().includes(needle));
  return (
    <Modal title={"Switch " + word} close={() => !pending && close()}>
      <div className="schema-picker">
        <div className="destination">{profile.name}</div>
        {switchNotes({
          engine: profile.engine,
          tableTabs,
          transaction: profile.transaction,
        }).map((note) => (
          <small key={note}>{note}</small>
        ))}
        {busy && (
          <p className="error" role="alert">
            Wait for running requests on this connection to finish.
          </p>
        )}
        <label>
          {"Find " + word}
          <input
            autoFocus
            value={filter}
            disabled={!list}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && names?.length === 1) choose(names[0]);
            }}
          />
        </label>
        {!list && !error && <p>Loading…</p>}
        {names && (
          <ul className="schema-list">
            {names.map((name) => (
              <li key={name}>
                <button
                  type="button"
                  aria-current={name === list.current ? "true" : undefined}
                  disabled={busy || !!pending}
                  onClick={() => choose(name)}
                >
                  <span>{name}</span>
                  {name === list.current && <Check size={14} />}
                  {name === pending && <small>Switching…</small>}
                </button>
              </li>
            ))}
          </ul>
        )}
        {names && !names.length && <p>No matching {word}s</p>}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
export const SchemaPicker = contained(SchemaPickerDialog, "dialog");
