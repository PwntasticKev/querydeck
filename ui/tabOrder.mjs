// Resolve both IDs at drop time. The worker may have completed a query or
// removed a tab while the user was dragging.
export function moveTab(tabs, id, beforeId) {
  const from = tabs.findIndex((t) => t.id === id);
  const to =
    beforeId === null ? tabs.length : tabs.findIndex((t) => t.id === beforeId);
  if (from < 0 || to < 0 || from === to || from + 1 === to) return tabs;
  const rest = tabs.filter((t) => t.id !== id);
  const index = to > from ? to - 1 : to;
  return [...rest.slice(0, index), tabs[from], ...rest.slice(index)];
}
