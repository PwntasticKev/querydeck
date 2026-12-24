// Connects SQL completion to the editor: reads the current statement from the
// syntax tree, loads the few tables it names, and shapes the suggestions.
import { ensureSyntaxTree } from "@codemirror/language";
import {
  closeCompletion,
  pickedCompletion,
  selectedCompletion,
} from "@codemirror/autocomplete";
import {
  analyze,
  columnOptions,
  foreignKeys,
  joinOptions,
  wordOptions,
} from "./completion.mjs";
import { metadataQueue } from "./metadata.mjs";

// Longer statements are generated data, where suggestions only slow typing.
const statementLimit = 60000;
const parseBudget = 20;
const tablesPerRequest = 16;

const isComment = (node) => /Comment$/.test(node.name);
const endsStatement = (node) => node.lastChild?.name === ";";

// The nodes of the statement around `pos`. A syntax error can split one
// statement into several nodes, so join them up to the next semicolon.
function statementNodes(state, pos) {
  const until = Math.min(state.doc.length, pos + 10000);
  const tree = ensureSyntaxTree(state, until, parseBudget);
  if (!tree) return null;
  const inner = tree.resolveInner(pos, -1);
  if (inner.name === "LineComment") return null;
  if (isComment(inner) && (pos < inner.to || !isClosedComment(state, inner)))
    return null;
  if (["String", "Number", "Bits", "Bytes", "SpecialVar"].includes(inner.name))
    return null;
  const nodes = [];
  let size = 0;
  const keep = (node) => {
    size += node.to - node.from;
    return size <= statementLimit;
  };
  const top = tree.topNode;
  for (
    let node = top.childBefore(pos);
    node && !(endsStatement(node) && node.to <= pos) && node.name !== ";";
    node = node.prevSibling
  ) {
    if (!keep(node)) return null;
    nodes.unshift(node);
  }
  if (nodes.length && endsStatement(nodes.at(-1))) return nodes;
  for (
    let node = nodes.length ? nodes.at(-1).nextSibling : top.childAfter(pos);
    node && node.name !== ";";
    node = node.nextSibling
  ) {
    if (!keep(node)) return null;
    nodes.push(node);
    if (endsStatement(node)) break;
  }
  return nodes;
}

const isClosedComment = (state, node) =>
  node.to - node.from > 3 && state.sliceDoc(node.to - 2, node.to) === "*/";

const kinds = {
  Identifier: "word",
  Keyword: "word",
  Type: "word",
  Builtin: "word",
  Bool: "word",
  Null: "word",
  QuotedIdentifier: "quoted",
};

export function statementTokens(state, pos, engine) {
  const nodes = statementNodes(state, pos);
  if (!nodes) return null;
  const tokens = [];
  for (const top of nodes) {
    const text = state.sliceDoc(top.from, top.to);
    top.cursor().iterate((node) => {
      const value = text.slice(node.from - top.from, node.to - top.from);
      const add = (kind) =>
        tokens.push({ kind, text: value, from: node.from, to: node.to });
      if (isComment(node)) return false;
      if (kinds[node.name]) return void add(kinds[node.name]);
      // SQLite also quotes names with square brackets.
      if (
        engine === "SQLite" &&
        node.name === "Brackets" &&
        /^\[[^\[\]]*\]$/.test(value)
      ) {
        add("quoted");
        return false;
      }
      if (node.node.firstChild) return;
      if (value && value !== ";")
        add(
          ["String", "Number", "Bits", "Bytes", "SpecialVar"].includes(
            node.name,
          )
            ? "literal"
            : "symbol",
        );
    });
  }
  return tokens;
}

// The three sources ask about the same state in turn.
const analyses = new WeakMap();
export function analysisAt(state, pos, engine) {
  const known = analyses.get(state);
  if (known?.pos === pos && known.engine === engine) return known.analysis;
  // Remember a miss too, so a script still being parsed costs one budget.
  const tokens = statementTokens(state, pos, engine);
  const analysis = tokens && analyze(tokens, pos, engine);
  analyses.set(state, { pos, engine, analysis });
  return analysis;
}

function tableIndex(tables, engine) {
  const exact = new Map();
  const lower = new Map();
  for (const [name, kind] of tables) {
    const entry = { name, kind };
    exact.set(name, entry);
    const key = name.toLowerCase();
    lower.set(key, lower.has(key) ? null : entry);
  }
  return (name, quoted) => {
    if (engine === "PostgreSQL")
      return exact.get(quoted ? name : name.toLowerCase()) ?? null;
    return exact.get(name) ?? lower.get(name.toLowerCase()) ?? null;
  };
}

function applyCall(view, completion, from, to) {
  const { label, call } = completion;
  const open = view.state.sliceDoc(to, to + 1) === "(";
  const cursor = open ? 0 : call === "after" ? 2 : 1;
  view.dispatch({
    changes: { from, to, insert: label + (open ? "" : "()") },
    selection: { anchor: from + label.length + cursor },
    scrollIntoView: true,
    userEvent: "input.complete",
    annotations: pickedCompletion.of(completion),
  });
}

const word = /^[\p{L}\p{N}_$]*$/u;
// Shifts the match past the qualifier that only the shown label has.
function getMatch(option, matched = []) {
  const shift = option.displayLabel
    ? option.displayLabel.length - option.label.length
    : 0;
  return matched.map((at) => at + shift);
}

function result(state, analysis, options) {
  const { typed, pos } = analysis;
  if (!options.length) return null;
  if (typed?.kind !== "quoted")
    return {
      from: typed?.from ?? pos,
      options: options.map((o) => (o.call ? { ...o, apply: applyCall } : o)),
      validFor: word,
      getMatch,
    };
  // Inside quotes only names fit. Finish the quoted name, including the
  // closing quote the editor may have added already.
  const close = typed.text[0] === "[" ? "]" : typed.text[0];
  if (typed.text.length < 2 || !typed.text.endsWith(close)) return null;
  const named = options.filter(
    (o) => ["property", "type"].includes(o.type) && !o.displayLabel,
  );
  if (!named.length) return null;
  return {
    from: typed.from + 1,
    to: typed.to,
    options: named.map((o) => ({
      ...o,
      apply: o.label.replaceAll(close, close + close) + close,
    })),
  };
}

const afterOperand = new Set(["operator", "table", "clause"]);

// `request(op, args)` sends one metadata request. `canReadKeys(view)` says
// whether the heavier foreign-key lookup is safe right now.
export function completionSources({
  dialect,
  engine,
  tables,
  request,
  canReadKeys = () => true,
}) {
  const table = tableIndex(tables, engine);
  const split = (text) => text?.trim().split(/\s+/) ?? [];
  const dialectWords = {
    keywords: split(dialect.spec.keywords),
    types: split(dialect.spec.types),
  };
  const metadata = metadataQueue(async (op, args) => {
    if (op === "columns") return (await request("columns", args)).rows;
    if (op === "schemas") return (await request("schemas")).current;
    return foreignKeys(await request("details", args), engine);
  });

  // Runs `suggest` with what is loaded, then again once the rest arrives.
  async function withMetadata(context, suggest) {
    for (let pass = 0; ; pass++) {
      const missing = new Map();
      const read = (op, args) => {
        const value = metadata.peek(op, args);
        if (value === undefined)
          missing.set(op + "\u0000" + args?.table, [op, args]);
        return value ?? undefined;
      };
      const options = suggest({
        tables,
        table,
        outputs: new Map(),
        columns: (name) => read("columns", { table: name }),
        keys: (name) => read("keys", { table: name }),
        schema: () => read("schemas"),
      });
      if (!missing.size || pass === 3) return options;
      await Promise.all(
        [...missing.values()]
          .slice(0, tablesPerRequest)
          .map(([op, args]) => metadata.load(op, args)),
      );
      if (context.aborted) return [];
    }
  }

  function words(context) {
    const analysis = analysisAt(context.state, context.pos, engine);
    if (!analysis) return null;
    const { typed, slot } = analysis;
    if (!context.explicit) {
      if (!typed) return null;
      // One letter after a table or expression is more likely an alias.
      if (afterOperand.has(slot) && context.pos - typed.from < 2) return null;
    }
    return result(
      context.state,
      analysis,
      wordOptions(analysis, {
        tables,
        dialectWords,
        explicit: context.explicit,
      }),
    );
  }

  async function columns(context) {
    const analysis = analysisAt(context.state, context.pos, engine);
    if (!analysis) return null;
    const { typed, slot } = analysis;
    if (!context.explicit && !typed && slot !== "member") return null;
    const options = await withMetadata(context, (lookup) =>
      columnOptions(analysis, lookup),
    );
    return context.aborted ? null : result(context.state, analysis, options);
  }

  async function joins(context) {
    const analysis = analysisAt(context.state, context.pos, engine);
    if (!analysis?.join || analysis.typed?.kind === "quoted") return null;
    const { typed, chain, pos } = analysis;
    const from = chain?.[0].from ?? typed?.from ?? pos;
    if (from === pos && !/\s/.test(context.state.sliceDoc(pos - 1, pos)))
      return null;
    if (context.view && !canReadKeys(context.view)) return null;
    const options = await withMetadata(context, (lookup) =>
      joinOptions(analysis, lookup),
    );
    if (context.aborted || !options.length) return null;
    return { from, options, validFor: /^[\w$.]*$/ };
  }
  return { words, columns, joins };
}

export function completionExtension(options) {
  const { words, columns, joins } = completionSources(options);
  const { dialect } = options;
  return [
    dialect.extension,
    ...[words, columns, joins].map((autocomplete) =>
      dialect.language.data.of({ autocomplete }),
    ),
  ];
}

// Enter on a word that is already complete should start a new line instead
// of "accepting" the same text. Run before the completion key bindings.
export function finishWord(view) {
  const chosen = selectedCompletion(view.state);
  if (!chosen || typeof chosen.apply === "function") return false;
  const text = chosen.apply ?? chosen.label;
  const { head } = view.state.selection.main;
  if (view.state.sliceDoc(Math.max(0, head - text.length), head) === text)
    closeCompletion(view);
  return false;
}
