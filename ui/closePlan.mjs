export function dirtyDraft(t) {
  return (
    !t.table && (t.savedSql == null ? !!t.sql.trim() : t.sql !== t.savedSql)
  );
}

// Resolve sides in the displayed order, independent of activation history.
export function closePlan(tabs, anchorId, mode, activeId) {
  const at = tabs.findIndex((t) => t.id === anchorId);
  const matches = (t, i) => {
    if (at < 0 || t.busy) return false;
    if (mode === "one") return i === at;
    if (t.pinned) return false;
    return (
      mode === "all" ||
      (mode === "others" && i !== at) ||
      (mode === "left" && i < at) ||
      (mode === "right" && i > at)
    );
  };
  const closing = tabs.filter(matches);
  const kept = tabs.filter((t, i) => !matches(t, i));
  const active = tabs.findIndex((t) => t.id === activeId);
  const next =
    kept.find((t) => t.id === activeId) ??
    kept.find((t) => t.id === anchorId) ??
    tabs.find((t, i) => i > active && !matches(t, i)) ??
    kept.at(-1);
  return { closing, kept, dirty: closing.filter(dirtyDraft), next };
}
