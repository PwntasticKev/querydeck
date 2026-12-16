import { isBinary } from "./rows.mjs";

// Re-indents valid JSON without re-serializing it, so number text, escapes
// and repeated keys stay exactly as stored. JSON.parse would round integers
// past 2^53 and keep only the last of two equal keys.
function indent(text) {
  let out = "";
  let depth = 0;
  let inString = false;
  const line = () => "\n" + "  ".repeat(depth);
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === "\\") out += text[++i];
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === "{" || c === "[") {
      const close = c === "{" ? "}" : "]";
      let j = i + 1;
      while (/\s/.test(text[j] ?? "")) j++;
      if (text[j] === close) {
        out += c + close;
        i = j;
      } else {
        depth++;
        out += c + line();
      }
    } else if (c === "}" || c === "]") {
      depth--;
      out += line() + c;
    } else if (c === ",") out += c + line();
    else if (c === ":") out += ": ";
    else if (!/\s/.test(c)) out += c;
  }
  return out;
}

// Formats a JSON object or array. Scalars and invalid JSON stay raw, so a
// quoted string or a number is never silently reformatted.
export function prettyJson(value) {
  if (typeof value !== "string" || !/^\s*[[{]/.test(value)) return null;
  try {
    JSON.parse(value);
  } catch {
    return null;
  }
  return indent(value.trim());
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
