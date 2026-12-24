// What went wrong and what was slow in this run, for Settings, About.
// Everything stays in memory and leaves the app only through Copy.
//
// Nothing here may repeat SQL, cell values, passwords, hosts, user names or
// file paths. Error messages often quote them, so a message is never kept:
// it is only matched against the fixed descriptions below, and anything
// unknown keeps no more than a known error name. Do not store raw text here.

const MAX_ERRORS = 20;
const MAX_SLOW = 20;
const MAX_FRAMES = 4;
export const SLOW_MS = 1000;

export const areas = Object.freeze({
  app: "App",
  sidebar: "Sidebar",
  tabs: "Tab bar",
  editor: "SQL editor",
  results: "Results",
  dialog: "Dialog",
  background: "Background",
  connection: "Connection",
});
const kinds = [
  [
    /^Cannot (read|set) propert|(undefined|null) is not an object/,
    "Used a missing value",
  ],
  [/is not a function/, "Called a missing function"],
  [/is not iterable/, "Read a value that is not a list"],
  [/is not defined|Can't find variable/, "Used a missing variable"],
  [/^Maximum (call stack|update depth)/, "Repeated without stopping"],
  [/not valid as a React child/, "Showed a value of the wrong type"],
];
const names = new Set([
  "AbortError",
  "DataError",
  "EvalError",
  "HierarchyRequestError",
  "IndexSizeError",
  "InvalidStateError",
  "NotAllowedError",
  "NotFoundError",
  "NotSupportedError",
  "QuotaExceededError",
  "RangeError",
  "ReferenceError",
  "SecurityError",
  "SyntaxError",
  "TypeError",
  "URIError",
]);
const outcomes = new Set(["Completed", "Failed", "Cancelled"]);

// Reading a thrown value can itself throw, and anything can be thrown.
function read(error, key) {
  try {
    const value = error?.[key];
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

// A fixed description, plus positions inside QueryDeck's own bundle.
export function describeError(error) {
  const message = read(error, "message");
  const name = read(error, "name");
  const react = /^Minified React error #(\d{1,4});/.exec(message);
  const known = kinds.find(([pattern]) => pattern.test(message));
  const kind = react
    ? "React error " + react[1]
    : (known?.[1] ?? "Unexpected error");
  // Only whole stack frames count, never text quoted in the message.
  const where = [];
  for (const line of read(error, "stack").split("\n")) {
    const frame =
      /^(?:\s+at .*|[^\s@]*@\S*)\/app\.js:(\d{1,7}):(\d{1,7})\)?$/.exec(line);
    if (frame) where.push(frame[1] + ":" + frame[2]);
    if (where.length === MAX_FRAMES) break;
  }
  return {
    kind: names.has(name) ? `${kind} (${name})` : kind,
    where: where.length ? "app.js " + where.join(", ") : "",
  };
}

const errors = [];
const slow = [];
function keep(list, max, item) {
  list.unshift(item);
  if (list.length > max) list.length = max;
}
export const recentErrors = () => [...errors];
export const slowRequests = () => [...slow];
export function clearDiagnostics() {
  errors.length = 0;
  slow.length = 0;
}

export function noteError(area, error) {
  const item = {
    at: Date.now(),
    area: areas[area] ?? "App",
    ...describeError(error),
  };
  keep(errors, MAX_ERRORS, item);
  return item;
}

// Every host reply passes through here. `crashed` names the place in our
// Rust code where a connection's worker panicked.
export function noteReply(op, reply) {
  if (reply.crashed !== undefined)
    keep(errors, MAX_ERRORS, {
      at: Date.now(),
      area: areas.connection,
      kind: "Stopped during " + action(op),
      where: /^[a-z_]{1,40}\.rs:\d{1,6}$/.test(reply.crashed)
        ? reply.crashed
        : "",
    });
  if (Number.isFinite(reply.ms) && reply.ms >= SLOW_MS)
    keep(slow, MAX_SLOW, {
      at: Date.now(),
      action: action(op),
      ms: Math.round(reply.ms),
      outcome: reply.cancelled
        ? "Cancelled"
        : reply.error
          ? "Failed"
          : "Completed",
    });
}
// Action names are constants in our own code. Refuse anything else.
const action = (op) =>
  typeof op === "string" && /^[a-zA-Z]{1,24}$/.test(op) ? op : "other";

// Errors outside rendering, such as in a click handler.
export function watchErrors(target) {
  target.addEventListener("error", (e) => {
    if (e.error) noteError("background", e.error);
  });
  target.addEventListener("unhandledrejection", (e) =>
    noteError("background", e.reason),
  );
}

export function webEngine(agent) {
  const edge = /\bEdg\/(\d+(?:\.\d+){0,3})/.exec(agent);
  if (edge) return "WebView2 " + edge[1];
  const chrome = /\bChrome\/(\d+(?:\.\d+){0,3})/.exec(agent);
  if (chrome) return "Chromium " + chrome[1];
  const webkit = /\bAppleWebKit\/(\d+(?:\.\d+){0,3})/.exec(agent);
  return webkit ? "WebKit " + webkit[1] : "Unknown";
}

export function duration(ms) {
  return ms < 10_000
    ? (ms / 1000).toFixed(2) + " s"
    : (ms / 1000).toFixed(1) + " s";
}
export const errorLine = (e) =>
  `${e.area}: ${e.kind}${e.where ? " at " + e.where : ""}`;
export const slowLine = (s) =>
  `${s.action}: ${duration(s.ms)}, ${outcomes.has(s.outcome) ? s.outcome.toLowerCase() : "unknown"}`;

// The text behind every Copy button.
export function report({ version, os, web, engine }, errors, slow) {
  const time = (at) => new Date(at).toISOString().slice(0, 19) + "Z";
  const list = (items, line) =>
    items.length ? items.map((i) => `- ${time(i.at)} ${line(i)}`) : ["- none"];
  return [
    `QueryDeck ${version}`,
    `System: ${os}`,
    `Web engine: ${web}`,
    ...(engine ? [`Database engine: ${engine}`] : []),
    "",
    "Recent internal errors",
    ...list(errors, errorLine),
    ...(slow
      ? [
          "",
          `Recent requests over ${SLOW_MS / 1000} s`,
          ...list(slow, slowLine),
        ]
      : []),
    "",
  ].join("\n");
}
