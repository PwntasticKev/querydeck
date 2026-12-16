import React, { useEffect, useState } from "react";
import { Copy } from "lucide-react";
import { call } from "./ipc";
import "./structure.css";

function List({ title, columns, rows, empty }) {
  return (
    <section aria-label={title}>
      <h3>{title}</h3>
      {rows.length ? (
        <div className="structure-table">
          <table>
            <thead>
              <tr>
                {columns.map((c) => (
                  <th key={c}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i}>
                  {row.map((v, j) => (
                    <td key={j} title={v ?? ""}>
                      {v}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>{empty}</p>
      )}
    </section>
  );
}

// Read-only. `version` changes whenever the structure grid reloads, so the
// details follow column changes made from the Structure tab.
export function StructureDetails({ db, table, version, copy }) {
  const [state, setState] = useState({ loading: true });
  useEffect(() => {
    let live = true;
    setState({ loading: true });
    call("details", { db, table }).then(
      ({ data }) => live && setState({ data }),
      (e) => live && setState({ error: e.message }),
    );
    return () => {
      live = false;
    };
  }, [db, table, version]);
  const { data, error, loading } = state;
  return (
    <div className="structure-details">
      {loading ? (
        <p>Loading indexes and constraints…</p>
      ) : error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : (
        <>
          <List
            title="Indexes"
            columns={["Index", "Unique", "Columns"]}
            rows={data.indexes}
            empty="No indexes"
          />
          <List
            title="Constraints"
            columns={["Constraint", "Kind", "Definition"]}
            rows={data.constraints}
            empty="No primary key, unique, foreign key or check constraints"
          />
          <section aria-label="DDL">
            <header>
              <h3>DDL</h3>
              {data.ddl && (
                <button type="button" onClick={() => copy(data.ddl, "DDL")}>
                  <Copy size={14} />
                  Copy DDL
                </button>
              )}
            </header>
            {data.reconstructed && (
              <small>
                Reconstructed from the PostgreSQL catalog. Partitioning,
                inheritance, storage options, comments, triggers and privileges
                are not included.
              </small>
            )}
            {data.ddl ? (
              <pre tabIndex={0}>{data.ddl}</pre>
            ) : (
              <p className="error">{data.ddlError}</p>
            )}
          </section>
        </>
      )}
    </div>
  );
}
