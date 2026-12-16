export function schemaWord(engine) {
  return engine === "MySQL" ? "database" : "schema";
}

export function canSwitch(profile) {
  return profile.engine !== "SQLite" && !!profile.tables && !profile.retired;
}

// What switching does to this connection's other work.
export function switchNotes({ engine, tableTabs, transaction }) {
  const notes = [
    "Every tab on this connection uses the new " +
      schemaWord(engine) +
      ". Query tabs keep their SQL.",
  ];
  if (tableTabs)
    notes.push(
      tableTabs === 1
        ? "The open table tab on this connection closes."
        : `The ${tableTabs} open table tabs on this connection close.`,
    );
  if (engine === "PostgreSQL")
    notes.push(
      "The schema goes first in search_path and the rest of the path is kept.",
    );
  if (engine === "PostgreSQL" && transaction === "open")
    notes.push("A transaction is open. Rolling it back undoes the switch.");
  return notes;
}
