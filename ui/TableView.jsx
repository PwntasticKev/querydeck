import React, { useState } from "react";
import { Modal } from "./shared";
import { contained } from "./Boundary";
export function viewLabel({ filter, sort }) {
  const op = {
    equals: "=",
    notequals: "≠",
    contains: "contains",
    null: "is null",
    notnull: "is not null",
  };
  return [
    filter &&
      [
        filter.column,
        op[filter.op],
        ...(["equals", "notequals", "contains"].includes(filter.op)
          ? [JSON.stringify(filter.value)]
          : []),
      ].join(" "),
    sort && sort.column + (sort.desc ? " descending" : " ascending"),
  ]
    .filter(Boolean)
    .join(" · ");
}
function TableViewDialog({ tab, connection, apply, close }) {
  const { filter, sort } = tab.browse ?? {};
  const [column, select] = useState(filter?.column ?? "");
  const [op, compare] = useState(filter?.op ?? "contains");
  const [value, setValue] = useState(filter?.value ?? "");
  const [order, sortBy] = useState(sort?.column ?? "");
  const [direction, setDirection] = useState(sort?.desc ? "desc" : "asc");
  const [error, fail] = useState("");
  const needsValue = ["contains", "equals", "notequals"].includes(op);
  const options = tab.grid.columns.map((name) => (
    <option key={name} value={name}>
      {name}
    </option>
  ));
  async function submit(e) {
    e.preventDefault();
    if (tab.busy) return;
    const message = await apply({
      target: tab.grid.target,
      filter: column
        ? { column, op, value: needsValue ? value : "" }
        : undefined,
      sort: order ? { column: order, desc: direction === "desc" } : undefined,
    });
    if (message) fail(message);
    else close();
  }
  return (
    <Modal
      title="Filter and sort table"
      close={() => {
        if (!tab.busy) close();
      }}
    >
      <form className="review" onSubmit={submit}>
        <div className="destination">
          {connection} · {tab.grid.target}
        </div>
        <small>
          Applies to the whole table. Text matching is case-sensitive. Sorting
          uses the column type.
        </small>
        <div className="pair">
          <label>
            Filter column
            <select
              autoFocus
              value={column}
              onChange={(e) => select(e.target.value)}
            >
              <option value="">No filter</option>
              {options}
            </select>
          </label>
          <label>
            Comparison
            <select
              disabled={!column}
              value={op}
              onChange={(e) => compare(e.target.value)}
            >
              <option value="contains">Contains</option>
              <option value="equals">Equals</option>
              <option value="notequals">Does not equal</option>
              <option value="null">Is null</option>
              <option value="notnull">Is not null</option>
            </select>
          </label>
        </div>
        {column && needsValue && (
          <label>
            Filter value
            <input
              value={value}
              required={op === "contains"}
              onChange={(e) => setValue(e.target.value)}
            />
          </label>
        )}
        <div className="pair">
          <label>
            Sort column
            <select value={order} onChange={(e) => sortBy(e.target.value)}>
              <option value="">Default order</option>
              {options}
            </select>
          </label>
          <label>
            Direction
            <select
              disabled={!order}
              value={direction}
              onChange={(e) => setDirection(e.target.value)}
            >
              <option value="asc">Ascending</option>
              <option value="desc">Descending</option>
            </select>
          </label>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <footer>
          <button disabled={tab.busy} type="button" onClick={close}>
            Cancel
          </button>
          <button
            className="primary"
            disabled={tab.busy || (!column && !order)}
          >
            Apply view
          </button>
        </footer>
      </form>
    </Modal>
  );
}
export const TableView = contained(TableViewDialog, "dialog");
