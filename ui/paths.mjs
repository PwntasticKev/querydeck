export const windows = /^win/i.test(globalThis.navigator?.platform ?? "");

export function absolutePath(path, onWindows) {
  if (!path || path.includes("\0")) return false;
  if (!onWindows) return path.startsWith("/");
  const normalized = path.replaceAll("\\", "/");
  // Accept drive roots and UNC shares. Exclude device namespaces and
  // paths whose interpretation depends on the current drive or directory.
  return (
    /^[a-z]:\//i.test(normalized) ||
    /^\/\/(?![.?]\/)[^/]+\/[^/]+\/.+/.test(normalized)
  );
}
