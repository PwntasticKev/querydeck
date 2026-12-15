import React from "react";
import { ContextMenu } from "./ContextMenu";
import { Table2, Columns3, SquareTerminal, Copy } from "lucide-react";

export function RelationMenu({ target, close, open, error }) {
  const { db, name, kind } = target;
  function go(view) {
    close();
    open(db, name, kind, "", undefined, view);
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(name);
      close();
    } catch {
      close();
      error("Could not copy the name. Clipboard access is unavailable.");
    }
  }
  return (
    <ContextMenu {...{ name, target, close }} className="relation-menu">
      <small title={name}>{name}</small>
      <button onClick={() => go("data")}>
        <Table2 />
        Open data
      </button>
      <button onClick={() => go("structure")}>
        <Columns3 />
        Open structure
      </button>
      <button onClick={() => go("project")}>
        <SquareTerminal />
        Query columns
      </button>
      <button onClick={copy}>
        <Copy />
        Copy name
      </button>
    </ContextMenu>
  );
}
