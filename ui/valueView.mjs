import { isBinary } from "./rows.mjs";

// Pretty-prints a JSON object or array. Scalars and invalid JSON stay raw,
// so a quoted string or a number is never silently reformatted.
export function prettyJson(value) {
  if (typeof value !== "string" || !/^\s*[[{]/.test(value)) return null;
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return null;
  }
}

export function describeValue(value) {
  if (value === null) return { kind: "null" };
  if (isBinary(value)) return { kind: "binary" };
  const json = prettyJson(value);
  return {
    kind: json ? "json" : "text",
    json,
    length: [...value].length,
    lines: value.split("\n").length,
  };
}
