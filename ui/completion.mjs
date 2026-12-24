// What can follow the cursor in one SQL statement. Pure: the caller supplies
// the statement's tokens and a lookup for whatever metadata has loaded.
import {
  structural,
  reservedNames,
  keywords,
  functionNames,
  noArguments,
} from "./completionWords.mjs";

const set = (text) => new Set(text.split(" "));
// A list of tables ends at any of these.
const clauseWords = set(
  "select from where group order having limit offset fetch window set values returning union intersect except for qualify",
);
const statementWords = set("insert replace update delete merge");
const beforeValue = set(
  "select distinct all where and or not having when then else case by like ilike in between returning on similar regexp rlike escape any some if",
);
const nameless = set(
  "as with recursive limit offset fetch interval collate savepoint window over",
);
const setWords = set("union intersect except");
const sources = set("from join straight_join");
const finished = set("end asc desc isnull notnull");

export const nameToken = (t) => t?.kind === "word" || t?.kind === "quoted";
const isSymbol = (t, text) => t?.kind === "symbol" && t.text === text;

// True for `b` in `a.b`. In `select a. from t` the name is still missing, so a
// separate clause word after the dot stays a keyword.
function afterDot(items, i) {
  const dot = items[i - 1];
  const t = items[i];
  return (
    isSymbol(dot, ".") &&
    !(
      t.kind === "word" &&
      t.from > dot.to &&
      structural.has(t.text.toLowerCase())
    )
  );
}

// The keyword at an index. Parts of a dotted name are never keywords.
function wordAt(items, i) {
  const t = items[i];
  if (t?.kind !== "word") return "";
  if (afterDot(items, i) || isSymbol(items[i + 1], ".")) return "";
  return t.text.toLowerCase();
}

export function unquote(token) {
  if (token.kind === "word") return token.text;
  const open = token.text[0];
  const close = open === "[" ? "]" : open;
  const end =
    token.text.length > 1 && token.text.endsWith(close) ? -1 : undefined;
  return token.text.slice(1, end).replaceAll(close + close, close);
}

// PostgreSQL folds unquoted names to lower case and compares exactly.
// SQLite and MySQL column and alias names ignore case.
function fold(token, engine) {
  const name = unquote(token);
  return engine === "PostgreSQL" && token.kind === "quoted"
    ? name
    : name.toLowerCase();
}
const foldName = (name, engine) =>
  engine === "PostgreSQL" ? name : name.toLowerCase();

export function quoteName(name, engine) {
  const plain =
    engine === "PostgreSQL" ? /^[a-z_][a-z0-9_]*$/ : /^[a-z_][a-z0-9_]*$/i;
  if (plain.test(name) && !reservedNames[engine].has(name.toLowerCase()))
    return name;
  const q = engine === "MySQL" ? "`" : '"';
  return q + name.replaceAll(q, q + q) + q;
}

// Nests the flat token list by parentheses. An unclosed one runs to the end.
export function nest(tokens) {
  const root = { items: [], from: 0, to: Infinity, closed: true };
  const stack = [root];
  for (const token of tokens) {
    const top = stack.at(-1);
    if (isSymbol(token, "(")) {
      const group = {
        kind: "group",
        items: [],
        from: token.from,
        to: Infinity,
        closed: false,
      };
      top.items.push(group);
      stack.push(group);
    } else if (isSymbol(token, ")")) {
      if (stack.length > 1) {
        top.to = token.to;
        top.closed = true;
        stack.pop();
      }
    } else top.items.push(token);
  }
  return root;
}

function isQuery(group) {
  const { items } = group;
  const first = wordAt(items, 0);
  if (["select", "with", "values"].includes(first)) return true;
  if (statementWords.has(first)) return items[1]?.kind !== "group";
  if (items[0]?.kind === "group") return isQuery(items[0]);
  // The select list is still being typed: `(| from orders)`.
  return !group.closed && items.some((_, i) => wordAt(items, i) === "from");
}

const names = (group) => group.items.filter(nameToken);

// `with a as (...), b (x) as (...)`. Returns the index after the list.
function readCtes(items, i, ctes) {
  const recursive = wordAt(items, i + 1) === "recursive";
  i += recursive ? 2 : 1;
  while (nameToken(items[i])) {
    const cte = { name: items[i++], recursive };
    if (items[i]?.kind === "group") cte.columns = names(items[i++]);
    if (wordAt(items, i) !== "as") break;
    i++;
    while (["not", "materialized"].includes(wordAt(items, i))) i++;
    if (items[i]?.kind !== "group") break;
    cte.body = items[i++];
    ctes.push(cte);
    if (!isSymbol(items[i], ",")) break;
    i++;
  }
  return i;
}

// One table, subquery or function in a FROM list, with its alias.
function readSource(items, i, block, inserting) {
  let lateral = false;
  while (["lateral", "only", "table"].includes(wordAt(items, i))) {
    lateral ||= wordAt(items, i) === "lateral";
    i++;
  }
  const first = items[i];
  const source = { from: first?.from, lateral };
  if (first?.kind === "group") {
    if (!isQuery(first)) {
      first.joins = true;
      readSources(first.items, block);
      return i + 1;
    }
    source.query = first;
    first.source = source;
    i++;
  } else {
    if (!nameToken(first) || structural.has(wordAt(items, i))) return i;
    const parts = [first];
    i++;
    while (nameToken(items[i + 1]) && afterDot(items, i + 1)) {
      parts.push(items[i + 1]);
      i += 2;
    }
    if (isSymbol(items[i], ".")) return i + 1;
    source.name = parts.at(-1);
    source.schema = parts.at(-2);
    if (parts.length > 2) source.unknown = true;
    if (!inserting && items[i]?.kind === "group") {
      source.unknown = true;
      i++;
    }
  }
  source.to = source.nameTo = items[i - 1].to;
  const as = wordAt(items, i) === "as";
  const alias = items[as ? i + 1 : i];
  if (nameToken(alias) && !structural.has(wordAt(items, as ? i + 1 : i))) {
    source.alias = alias;
    i += as ? 2 : 1;
    source.to = alias.to;
    if (!inserting && items[i]?.kind === "group") {
      source.columns = names(items[i]);
      i++;
    }
  }
  block.sources.push(source);
  return i;
}

// A parenthesised join: `from (a join b on ...)`.
function readSources(items, block) {
  let i = readSource(items, 0, block);
  while (i < items.length) {
    const word = wordAt(items, i);
    if (word === "on")
      block.marks.push({
        word,
        from: items[i].from,
        source: block.sources.at(-1),
      });
    i =
      sources.has(word) || isSymbol(items[i], ",")
        ? readSource(items, i + 1, block)
        : i + 1;
  }
}

// Splits one nesting level into query blocks. Every SELECT is its own block,
// so the sides of a UNION never see each other's tables.
function readLevel(items) {
  const level = { ctes: [], blocks: [], union: false };
  let block = null;
  let target = null;
  const open = (type, i, tables = []) => {
    block = { type, start: i, from: items[i].from, sources: tables, marks: [] };
    level.blocks.push(block);
    mark(i);
  };
  const mark = (i, word = wordAt(items, i)) =>
    block.marks.push({
      word,
      from: items[i].from,
      index: i,
      source: block.sources.at(-1),
    });
  for (let i = 0; i < items.length;) {
    const word = wordAt(items, i);
    const previous = wordAt(items, i - 1);
    const next = wordAt(items, i + 1);
    if (word === "with" && nameToken(items[i + 1]) && !level.ctes.length) {
      const after = readCtes(items, i, level.ctes);
      if (after > i + 1 && level.ctes.length) {
        i = after;
        continue;
      }
    }
    if (word === "select") open("select", i);
    else if (
      statementWords.has(word) &&
      items[i + 1]?.kind !== "group" &&
      (!block || block.type === "select") &&
      !["for", "on", "key", "do", "no"].includes(previous)
    ) {
      open(word === "replace" ? "insert" : word, i);
      if (word === "update") {
        if (next === "or") i += 2;
        while (["ignore", "low_priority"].includes(wordAt(items, i + 1))) i++;
        i = readSource(items, i + 1, block);
        continue;
      }
    } else if (
      word === "on" &&
      target &&
      ["conflict", "duplicate"].includes(next)
    ) {
      const excluded = { ...target, alias: { kind: "word", text: "excluded" } };
      open("upsert", i, next === "conflict" ? [target, excluded] : [target]);
      i++;
    } else if (word === "returning" && target) open("returning", i, [target]);
    else if (block) {
      const inserting = ["insert", "merge"].includes(block.type);
      if (
        word === "from" &&
        previous === "distinct" &&
        ["is", "not"].includes(wordAt(items, i - 2))
      ) {
        i++;
        continue;
      }
      if (word === "into" && inserting) {
        mark(i);
        i = readSource(items, i + 1, block, true);
        target = block.sources[0] ?? null;
        continue;
      }
      if (
        word === "from" ||
        sources.has(word) ||
        (word === "using" &&
          ["delete", "merge"].includes(block.type) &&
          (items[i + 1]?.kind !== "group" || isQuery(items[i + 1])))
      ) {
        mark(i);
        const count = block.sources.length;
        let lead = i - 1;
        while (
          ["inner", "outer", "left", "right", "full"].includes(
            wordAt(items, lead),
          )
        )
          lead--;
        i = readSource(items, i + 1, block);
        if (block.sources.length > count)
          block.sources[count].natural = wordAt(items, lead) === "natural";
        continue;
      }
      if (word === "using" && items[i + 1]?.kind === "group") {
        const source = block.sources.at(-1);
        if (source) source.shared = names(items[i + 1]);
        items[i + 1].shared = true;
      } else if (word === "on") mark(i);
      else if (word === "update" && previous === "key") mark(i, "set");
      else if (clauseWords.has(word)) {
        if (setWords.has(word)) level.union = true;
        if (!(word === "group" || word === "order") || next === "by") mark(i);
        else if (!items[i + 1]) mark(i);
      } else if (isSymbol(items[i], ",") && listsTables(block)) {
        i = readSource(items, i + 1, block);
        continue;
      }
    }
    i++;
  }
  return level;
}

const tableClause = (word) =>
  sources.has(word) || ["on", "using", "update"].includes(word);
const listsTables = (block) => tableClause(block.marks.at(-1)?.word);

// The innermost query around the cursor, the tables it can see, and the
// kind of thing that can be typed next.
export function analyze(tokens, pos, engine) {
  const typed = tokens.find((t) => nameToken(t) && t.from < pos && pos <= t.to);
  // A finished quoted name, or one still being typed inside its quotes.
  if (typed?.kind === "quoted" && pos === typed.to) return null;
  const root = nest(tokens);
  let group = root;
  let levelGroup = root;
  let level = readLevel(root.items);
  let ctes = [];
  let outer = [];
  let block = null;
  let parent = null;
  const locate = () => {
    block = level.blocks.findLast((b) => b.from < pos) ?? null;
    if (!block && level.blocks.length && level.blocks[0].type === "implicit")
      block = level.blocks[0];
  };
  const visible = () => {
    const clause = clauseAt(block, pos);
    return (block?.sources ?? []).filter(
      (s) =>
        !(typed && (s.name === typed || s.alias === typed)) &&
        // A join condition can only use tables that came before it.
        (clause?.word !== "on" || s.from < pos),
    );
  };
  locate();
  for (;;) {
    const inside = group.items.findIndex(
      (t) => t.kind === "group" && t.from < pos && (pos < t.to || !t.closed),
    );
    if (inside < 0) break;
    const child = group.items[inside];
    parent = { items: group.items, index: inside };
    if (isQuery(child)) {
      const at = level.ctes.findIndex((cte) => cte.body === child);
      const seen =
        at < 0
          ? level.ctes
          : level.ctes.filter(
              (cte, i) =>
                i < at || (i === at && (cte.recursive || engine === "SQLite")),
            );
      if (at >= 0) outer = [];
      else if (child.source)
        outer = child.source.lateral
          ? [block.sources.filter((s) => s.from < child.from), ...outer]
          : outer;
      else if (block) outer = [visible(), ...outer];
      ctes = [...seen, ...ctes];
      level = readLevel(child.items);
      if (!level.blocks.length && wordAt(child.items, 0) !== "with") {
        const fromAt = child.items.findIndex(
          (_, i) => wordAt(child.items, i) === "from",
        );
        if (fromAt >= 0) level = implicitLevel(child.items, fromAt);
      }
      group = levelGroup = child;
      locate();
    } else group = child;
  }
  const scope = [...level.ctes.filter((cte) => cte.body.from < pos), ...ctes];
  const before = group.items.filter(
    (t) =>
      t !== typed &&
      (t.kind === "group" ? t.closed && t.to <= pos : t.to <= pos),
  );
  const clause = clauseAt(block, pos);
  const context = {
    engine,
    pos,
    typed,
    group,
    parent,
    before,
    level,
    block,
    clause,
    ctes: scope,
    sources: visible(),
    outer,
    statement: wordAt(root.items, 0),
    root,
    levelGroup,
  };
  return { ...context, ...slot(context) };
}

const clauseAt = (block, pos) => block?.marks.findLast((m) => m.from < pos);

// `(id, | from orders`: treat the unfinished list as a SELECT.
function implicitLevel(items, at) {
  const block = {
    type: "implicit",
    start: -1,
    from: items[0]?.from ?? 0,
    sources: [],
    marks: [{ word: "select", from: -1, index: -1 }],
  };
  block.marks.push({ word: "from", from: items[at].from, index: at });
  readSource(items, at + 1, block);
  return { ctes: [], blocks: [block], union: false };
}

const column = (extra) => ({ slot: "value", ...extra });

function slot(context) {
  const { before, block, clause, group, parent, typed } = context;
  const last = before.length - 1;
  const previous = before[last];
  const word = wordAt(before, last);
  if (isSymbol(previous, ".")) {
    const chain = [];
    for (
      let i = last;
      isSymbol(before[i], ".") && nameToken(before[i - 1]);
      i -= 2
    )
      chain.unshift(before[i - 1]);
    if (!chain.length) return { slot: "none" };
    const owner = slot({
      ...context,
      before: before.slice(0, last + 1 - chain.length * 2),
    });
    return { slot: "member", chain, owner: owner.slot, join: owner.join };
  }
  const nested = parent && group === parent.items[parent.index];
  const lead = nested ? wordAt(parent.items, parent.index - 1) : "";
  const subquery = nested && isQuery(group);
  const fresh = !previous;

  if (nested && !subquery) {
    // Name lists that belong to one table.
    const list = targetList(context, lead);
    if (list) return fresh || isSymbol(previous, ",") ? list : { slot: "none" };
    if (group.joins || (fresh && tableClause(lead) && lead !== "on")) {
      if (fresh) return { slot: "source", query: true };
    } else if (fresh) {
      if (lead === "as") return { slot: "query" };
      if (lead === "over") return { slot: "window" };
      if (lead === "values") return { slot: "values" };
      if (!block) return { slot: "ddl" };
      return column({ query: true });
    }
    if (word === "as")
      return ["cast", "try_cast", "convert"].includes(lead)
        ? { slot: "type" }
        : { slot: "none" };
    if (clause?.word === "values" && block?.type === "insert")
      return isSymbol(previous, ",")
        ? { slot: "values" }
        : { slot: "operator" };
  }
  if (fresh) return { slot: "start" };
  if (isSymbol(previous, ":") && isSymbol(before[last - 1], ":"))
    return { slot: "type" };
  if (nameless.has(word)) return { slot: "none" };
  if (!block) return ddlSlot(before, word, context);
  if (word === "exists") return { slot: "none" };
  if (["group", "order", "partition"].includes(word)) return { slot: "by" };
  if (
    setWords.has(word) ||
    (word === "all" && setWords.has(wordAt(before, last - 1)))
  )
    return { slot: "query" };
  if (block.type === "upsert" && clause?.word === "on")
    return { slot: word === "do" || word === "update" ? "none" : "conflict" };
  if (word === "is") return { slot: "is" };
  const plainGroup = nested && !subquery && !group.joins;
  if (!plainGroup) {
    if (
      sources.has(word) ||
      word === "into" ||
      ["only", "lateral"].includes(word)
    )
      return word === "into" && !["insert", "merge"].includes(block.type)
        ? { slot: "none" }
        : { slot: "source" };
    if (word === "using" && block.type !== "select") return { slot: "source" };
    if (word === "update" && block.type === "update") return { slot: "source" };
    if (["insert", "delete", "merge", "replace"].includes(word))
      return { slot: "none" };
    if (word === "set" || (word === "update" && clause?.word === "set"))
      return ["update", "upsert", "insert", "merge"].includes(block.type)
        ? target(context)
        : { slot: "none" };
  } else if (word === "from") return column();
  if (word === "values") return { slot: "none" };
  if (isSymbol(previous, ",")) {
    if (plainGroup) return column();
    if (clause?.word === "set") return target(context);
    if (tableClause(clause?.word)) return { slot: "source" };
    if (["values", "limit"].includes(clause?.word)) return { slot: "none" };
    return column();
  }
  if (beforeValue.has(word))
    return column({
      first: word === "select",
      join: word === "on" && clause?.word === "on" ? clause.source : undefined,
    });
  if (previous.kind === "symbol") {
    const star =
      previous.text === "*" &&
      (!before[last - 1] ||
        ["select", "distinct", "all", "returning"].includes(
          wordAt(before, last - 1),
        ) ||
        isSymbol(before[last - 1], ",") ||
        isSymbol(before[last - 1], "."));
    if (star) return { slot: "operator" };
    // `set a = |` leaves the target list, `a, b` returns to it.
    return column();
  }
  if (structural.has(word) && !finished.has(word)) return { slot: "clause" };
  const named = block.sources.some(
    (s) => (typed && s.alias === typed ? s.nameTo : s.to) === previous.to,
  );
  return { slot: named ? "table" : "operator" };
}

function target({ block, engine }) {
  // MySQL can update several joined tables, so names there may need a prefix.
  if (engine === "MySQL" && block.type === "update" && block.sources.length > 1)
    return column();
  return { slot: "target", source: block.sources[0] };
}

// `insert into t (|`, `on conflict (|`, `join t using (|` and
// `create index i on t (|`.
function targetList({ block, parent, group, statement, before }, lead) {
  const { items, index } = parent;
  if (group.shared || (lead === "using" && block))
    return {
      slot: "shared",
      joined: block.sources.filter((s) => s.from < group.from),
    };
  if (lead === "conflict" && block?.type === "upsert")
    return { slot: "target", source: block.sources[0] };
  if (block?.type === "insert") {
    const into = block.sources[0];
    return into && items[index - 1]?.to === into.to
      ? { slot: "target", source: into }
      : null;
  }
  if (block || !["create", "alter"].includes(statement) || before.length > 999)
    return null;
  let at = index - 1;
  if (!nameToken(items[at])) return null;
  const name = items[at--];
  let schema;
  if (isSymbol(items[at], ".") && nameToken(items[at - 1])) {
    schema = items[at - 1];
    at -= 2;
  }
  return ["on", "references"].includes(wordAt(items, at))
    ? { slot: "target", source: { name, schema } }
    : null;
}

function ddlSlot(before, word, { statement }) {
  const words = before.map((_, i) => wordAt(before, i));
  if (["truncate", "describe", "references", "analyze"].includes(word))
    return { slot: "source" };
  if (word === "desc" && before.length === 1) return { slot: "source" };
  if (["alter", "drop", "truncate"].includes(statement)) {
    const table = words.findIndex((w) => w === "table" || w === "view");
    const rest = words.slice(table + 1);
    if (table >= 0) {
      if (!rest.length || rest.join(" ") === "if exists")
        return { slot: "source" };
      if (isSymbol(before.at(-1), ",") && statement === "drop")
        return { slot: "source" };
    }
    if (statement === "alter" && table >= 0) {
      const block = { sources: [], marks: [] };
      const start = table + 1 + (rest[0] === "if" ? 2 : 0);
      readSource(before, start, block, true);
      const verb = words.at(-1) === "column" ? words.at(-2) : words.at(-1);
      if (["drop", "alter", "rename", "modify", "change"].includes(verb))
        return words.at(-1) === "column" || verb === "modify"
          ? { slot: "target", source: block.sources[0] }
          : { slot: "ddl" };
      if (words.at(-1) === "column") return { slot: "none" };
    }
  }
  if (word === "on" && statement === "create") return { slot: "source" };
  if (["table", "view", "index", "schema", "database"].includes(word))
    return { slot: "none" };
  return { slot: "ddl" };
}

// --- Columns ---------------------------------------------------------------

// `lookup.table(name, exact)` finds a catalog relation, `lookup.columns`
// returns `[name, type, key]` rows or nothing while they are not loaded, and
// `lookup.schema()` names the schema the catalog was read from.
function catalogTable(source, lookup, engine) {
  if (!source?.name || source.unknown) return null;
  if (source.schema && !isCurrentSchema(source.schema, lookup, engine))
    return null;
  return lookup.table(
    unquote(source.name),
    engine === "PostgreSQL" && source.name.kind === "quoted",
  );
}

function isCurrentSchema(token, lookup, engine) {
  if (engine === "SQLite") return fold(token, engine) === "main";
  const name = engine === "MySQL" ? unquote(token) : fold(token, engine);
  return lookup.schema() === name;
}

function findCte(source, ctes, engine) {
  if (!source.name || source.schema || source.unknown) return null;
  const name = fold(source.name, engine);
  return ctes.find((cte) => fold(cte.name, engine) === name) ?? null;
}

const columnName = (token, engine) =>
  engine === "PostgreSQL" ? fold(token, engine) : unquote(token);

const renamed = (columns, tokens, engine) =>
  tokens
    ? [
        ...tokens.map((token, i) => ({
          ...columns?.[i],
          name: columnName(token, engine),
        })),
        ...(columns ?? []).slice(tokens.length),
      ]
    : columns;

// Columns of a table, CTE or subquery, or null when they cannot be known.
export function sourceColumns(source, ctes, lookup, engine, depth = 0) {
  if (!source || depth > 8) return null;
  if (source.query)
    return renamed(
      outputColumns(source.query, ctes, lookup, engine, depth + 1),
      source.columns,
      engine,
    );
  const cte = findCte(source, ctes, engine);
  if (cte) {
    // A body sees the CTEs listed before it, never itself.
    const earlier = ctes.filter((other) => other.name.from < cte.name.from);
    const body = outputColumns(cte.body, earlier, lookup, engine, depth + 1);
    return renamed(renamed(body, cte.columns, engine), source.columns, engine);
  }
  const table = catalogTable(source, lookup, engine);
  const rows = table && lookup.columns(table.name);
  if (!rows) return null;
  return renamed(
    rows.map(([name, type, key]) => ({ name, type, key: key === "1" })),
    source.columns,
    engine,
  );
}

function split(items) {
  const parts = [[]];
  for (const t of items)
    if (isSymbol(t, ",")) parts.push([]);
    else parts.at(-1).push(t);
  return parts.filter((part) => part.length);
}

function outputColumns(group, ctes, lookup, engine, depth) {
  if (depth > 8) return null;
  // Chained CTEs can refer to the same body many times over.
  const known = lookup.outputs?.get(group);
  if (known) return known;
  const level = readLevel(group.items);
  const inner = [...level.ctes, ...ctes];
  const block = level.blocks[0];
  const nested = group.items[0];
  const result = block
    ? blockOutput(block, group.items, inner, lookup, engine, depth)
    : nested?.kind === "group"
      ? outputColumns(nested, inner, lookup, engine, depth + 1)
      : null;
  if (result) lookup.outputs?.set(group, result);
  return result;
}

function blockOutput(block, items, ctes, lookup, engine, depth = 0) {
  const at = block.marks.findIndex((m) =>
    block.type === "select" ? m.word === "select" : m.word === "returning",
  );
  if (at < 0) return null;
  const start = block.marks[at].index + 1;
  const end = block.marks[at + 1]?.index ?? items.length;
  let list = items.slice(start, end);
  if (["distinct", "all"].includes(wordAt(list, 0))) {
    list = list.slice(1);
    if (wordAt(list, 0) === "on" && list[1]?.kind === "group")
      list = list.slice(2);
  }
  const of = (source) =>
    sourceColumns(source, ctes, lookup, engine, depth + 1) ?? [];
  const result = new Map();
  const add = (c) => {
    const key = foldName(c.name, engine);
    if (!result.has(key)) result.set(key, { name: c.name, type: c.type });
  };
  for (const part of split(list)) {
    const last = part.at(-1);
    if (isSymbol(last, "*")) {
      if (part.length === 1) block.sources.flatMap(of).forEach(add);
      else if (part.length === 3 && nameToken(part[0]))
        block.sources
          .filter((s) => sourceName(s, engine) === fold(part[0], engine))
          .flatMap(of)
          .forEach(add);
      continue;
    }
    if (!nameToken(last)) continue;
    const path = part.every((t, i) =>
      i % 2 ? isSymbol(t, ".") : nameToken(t),
    );
    const name = columnName(last, engine);
    if (path) {
      const owner = part.length > 1 ? fold(part.at(-3), engine) : null;
      const match = block.sources
        .filter((s) => !owner || sourceName(s, engine) === owner)
        .flatMap(of)
        .find((c) => foldName(c.name, engine) === foldName(name, engine));
      add({ name, type: match?.type });
    } else if (
      wordAt(part, part.length - 2) === "as" ||
      (part.length > 1 &&
        !structural.has(wordAt(part, part.length - 1)) &&
        !["null", "true", "false"].includes(wordAt(part, part.length - 1)) &&
        part.at(-2).kind !== "symbol" &&
        !structural.has(wordAt(part, part.length - 2)))
    )
      add({ name });
  }
  return [...result.values()];
}

const sourceName = (s, engine) => {
  const token = s.alias ?? s.name;
  return token ? fold(token, engine) : null;
};
const qualifier = (s) => (s.alias ?? s.name)?.text;
const sourceLabel = (s) =>
  s.name ? unquote(s.name) : s.alias ? unquote(s.alias) : "subquery";

// --- Suggestions -----------------------------------------------------------

// The matcher prefers an exact case match so strongly that `na` would list
// every lower-case keyword above a `Name` column. Even that out.
function lift(label, typed) {
  const a = label[0],
    b = typed?.[0];
  return b && a !== b && a.toLowerCase() === b.toLowerCase() ? 200 : 0;
}

// Of two names that match equally well, the shorter one is closer.
const closeness = (name, typed) => (typed ? name.length / 100 : 0);

const detail = (...parts) => parts.filter(Boolean).join(" · ");

function columnOption(c, i, { engine, typed, prefix, table, boost }) {
  const name = quoteName(c.name, engine);
  return {
    label: c.name,
    ...(prefix ? { displayLabel: prefix + "." + c.name } : {}),
    type: "property",
    detail: detail(table, c.type?.toLowerCase()),
    apply: prefix ? prefix + "." + name : name,
    boost: boost - i / 1000 + lift(c.name, typed),
  };
}

const typedText = (a) =>
  a.typed ? unquote(a.typed).slice(0, a.pos - a.typed.from) : "";

// Columns for the cursor, including after `alias.`. Waits on nothing: names
// whose metadata is missing are simply absent, and the lookup records them.
export function columnOptions(analysis, lookup) {
  const { engine, ctes, block, level, levelGroup } = analysis;
  const typed = typedText(analysis);
  const of = (source) => sourceColumns(source, ctes, lookup, engine);
  const list = (columns, extra) =>
    (columns ?? []).map((c, i) =>
      columnOption(c, i, { engine, typed, boost: 60, ...extra }),
    );

  if (analysis.slot === "member") {
    const { chain, owner } = analysis;
    if (owner === "source" || owner === "target") {
      if (owner === "target") {
        const s = block?.sources.find(
          (s) => sourceName(s, engine) === fold(chain[0], engine),
        );
        return chain.length === 1 && s ? list(of(s)) : [];
      }
      return chain.length === 1 && isCurrentSchema(chain[0], lookup, engine)
        ? tableOptions(lookup.tables, engine, typed, 60)
        : [];
    }
    if (chain.length > 2 || !block || block.type === "insert") return [];
    const name = fold(chain.at(-1), engine);
    for (const scope of [analysis.sources, ...analysis.outer]) {
      const s = scope.find((s) =>
        chain.length === 2
          ? !s.alias &&
            s.schema &&
            s.name &&
            fold(s.name, engine) === name &&
            fold(s.schema, engine) === fold(chain[0], engine)
          : sourceName(s, engine) === name,
      );
      if (s) return list(of(s));
    }
    // Columns first, FROM later: the name can only be a catalog table.
    return !analysis.sources.length && chain.length === 1
      ? list(of({ name: chain[0] }))
      : [];
  }
  if (analysis.slot === "target") return list(of(analysis.source));
  if (analysis.slot === "shared") {
    const [joined, ...rest] = analysis.joined.toReversed().map(of);
    const earlier = new Set(
      rest.flatMap((c) => c ?? []).map((c) => foldName(c.name, engine)),
    );
    return list(joined?.filter((c) => earlier.has(foldName(c.name, engine))));
  }
  if (analysis.slot !== "value" || !block) return [];
  // INSERT ... VALUES expressions cannot read the table being filled.
  if (block.type === "insert") return [];

  const clause = analysis.clause?.word;
  const output = () =>
    blockOutput(level.blocks[0], levelGroup.items, ctes, lookup, engine) ?? [];
  if (level.union && clause === "order") return list(output());

  const options = [];
  const shadow = new Set();
  [analysis.sources, ...analysis.outer].forEach((scope, distance) => {
    const seen = new Set();
    const loaded = scope.map((source) => ({
      source,
      columns: of(source) ?? [],
    }));
    const counts = new Map();
    for (const entry of loaded) {
      const { source } = entry;
      const merged = new Set(source.shared?.map((t) => fold(t, engine)));
      // Columns merged by USING or NATURAL are one unqualified column.
      entry.columns = entry.columns.filter((c) => {
        const key = foldName(c.name, engine);
        const same = counts.has(key) && (merged.has(key) || source.natural);
        if (!same) counts.set(key, (counts.get(key) ?? 0) + 1);
        return !same;
      });
    }
    for (const { source, columns } of loaded)
      columns.forEach((c, i) => {
        const key = foldName(c.name, engine);
        const clash = counts.get(key) > 1 || shadow.has(key);
        const prefix = clash ? qualifier(source) : undefined;
        if (clash && !prefix) return;
        seen.add(key);
        options.push(
          columnOption(c, i, {
            engine,
            typed,
            prefix,
            table: sourceLabel(source),
            boost: distance ? 20 : 60,
          }),
        );
      });
    seen.forEach((key) => shadow.add(key));
  });
  if (["order", "group"].includes(clause))
    for (const c of blockOutput(
      block,
      levelGroup.items,
      ctes,
      lookup,
      engine,
    ) ?? [])
      if (!shadow.has(foldName(c.name, engine)))
        options.push(
          columnOption(c, 0, { engine, typed, table: "alias", boost: 65 }),
        );
  return options;
}

export function tableOptions(tables, engine, typed, boost) {
  return tables.map(([name, kind]) => {
    const quoted = quoteName(name, engine);
    return {
      label: name,
      type: "type",
      detail: kind ?? "table",
      ...(quoted === name ? {} : { apply: quoted }),
      boost: boost + lift(name, typed) - closeness(name, typed),
    };
  });
}

const slotKeywords = {
  start: ["start"],
  query: ["query"],
  value: ["operand"],
  operator: ["operator"],
  clause: ["operator", "table"],
  table: ["table"],
  is: ["is"],
  window: ["window"],
  values: ["values"],
  by: ["by"],
  conflict: ["conflict"],
};

// Follow the case of the keywords already in the statement, then the typing.
function upperCase({ root }, typed) {
  const first = root.items.find(
    (t, i) =>
      structural.has(wordAt(root.items, i)) ||
      statementWords.has(wordAt(root.items, i)),
  );
  const sample = first && first.text.length > 1 ? first.text : typed;
  return /[A-Z]/.test(sample) && !/[a-z]/.test(sample);
}

function functionOption(name, upper, typed) {
  const label = upper ? name.toUpperCase() : name;
  return {
    label,
    type: "function",
    call: noArguments.has(name) ? "after" : "inside",
    boost: -20 + lift(label, typed) - closeness(name, typed),
  };
}

// Everything that needs no metadata beyond the catalog itself.
export function wordOptions(analysis, { tables, dialectWords, explicit }) {
  const { slot, engine, sources: seen, ctes, block } = analysis;
  const typed = typedText(analysis);
  if (["none", "member", "target", "shared"].includes(slot)) return [];
  const upper = upperCase(analysis, typed);
  const typedUpper = /[A-Z]/.test(typed) && !/[a-z]/.test(typed);
  const add = (phrase, boost) => {
    const label = upper ? phrase.toUpperCase() : phrase;
    return { label, type: "keyword", boost: boost + lift(label, typed) };
  };
  const options = [];
  const phrases = (kinds, boost) =>
    kinds.forEach((kind) =>
      keywords[kind].forEach((p, i) => options.push(add(p, boost - i / 100))),
    );
  if (slot === "source") {
    for (const cte of ctes)
      options.push({
        label: unquote(cte.name),
        apply: cte.name.text,
        type: "type",
        detail: "CTE",
        boost: 70 + lift(unquote(cte.name), typed),
      });
    options.push(...tableOptions(tables, engine, typed, 60));
    if (analysis.query) phrases(["query"], 0);
    return options;
  }
  if (slot === "type" || slot === "ddl")
    for (const type of new Set(dialectWords.types))
      options.push({ ...add(type, 0), type: "type" });
  if (slot === "type") return options;
  if (slot === "ddl")
    for (const word of new Set(dialectWords.keywords))
      options.push(add(word, 0));
  phrases(slotKeywords[slot] ?? [], slot === "value" ? -10 : 10);
  if (slot === "value") {
    if (analysis.first) phrases(["first"], 0);
    if (analysis.query) phrases(["query"], 5);
  }
  if (slot === "value" || slot === "values")
    for (const name of functionNames[engine])
      options.push(functionOption(name, typedUpper, typed));
  if (slot === "value" && block?.type !== "insert") {
    if (seen.length > 1 || seen.some((s) => s.alias))
      for (const s of [seen, ...analysis.outer].flat())
        if (qualifier(s))
          options.push({
            label: unquote(s.alias ?? s.name),
            apply: qualifier(s),
            type: "variable",
            detail: s.alias ? sourceLabel(s) : "table",
            boost: 30,
          });
    if (!seen.length && !analysis.outer.length)
      options.push(...tableOptions(tables, engine, typed, -40));
  }
  // The rest of the engine's vocabulary, only when asked for.
  if (explicit && ["value", "operator", "table", "clause"].includes(slot)) {
    const known = new Set(options.map((o) => o.label.toLowerCase()));
    for (const word of new Set(dialectWords.keywords))
      if (!known.has(word)) options.push(add(word, -90));
  }
  return options;
}

// --- Joins -----------------------------------------------------------------

const ident = String.raw`(?:"(?:[^"]|"")+"|\x60(?:[^\x60]|\x60\x60)+\x60|[^\s"\x60(),.]+)`;
const identList = String.raw`\((${ident}(?:, ?${ident})*)\)`;
const foreignKey = new RegExp(
  String.raw`FOREIGN KEY ${identList} REFERENCES (?:(${ident})\.)?(${ident}) ?${identList}`,
);
const bare = (text) =>
  /^["`]/.test(text) ? unquote({ kind: "quoted", text }) : text;
const bareList = (text) =>
  [...text.matchAll(new RegExp(ident, "g"))].map(([name]) => bare(name));

// Reads foreign keys from a details reply. A key to another schema is left
// out because the catalog cannot confirm its table.
export function foreignKeys(details, engine) {
  if (!details) return [];
  const lines =
    engine === "MySQL"
      ? (details.ddl ?? "").split("\n").filter((l) => /^\s*CONSTRAINT /.test(l))
      : (details.constraints ?? [])
          .filter(([, kind]) => kind === "foreign key")
          .map(([, , definition]) => definition ?? "");
  const keys = [];
  for (const line of lines) {
    if (engine === "SQLite") {
      const match = line.match(
        /^\((.+?)\) references (.+?)(?: \((.+?)\))?(?: on (?:update|delete) .+)?$/,
      );
      if (match)
        keys.push({
          columns: match[1].split(", "),
          table: match[2],
          references: match[3]?.split(", ") ?? null,
        });
      continue;
    }
    const match = line.match(foreignKey);
    if (match && !match[2])
      keys.push({
        columns: bareList(match[1]),
        table: bare(match[3]),
        references: bareList(match[4]),
      });
  }
  return keys;
}

// Whole conditions for `join t on |`, from foreign keys in either direction.
export function joinOptions(analysis, lookup) {
  const { engine, join, ctes } = analysis;
  if (!join) return [];
  const relation = (source) => {
    if (findCte(source, ctes, engine)) return null;
    const table = catalogTable(source, lookup, engine);
    return table && table.kind !== "view" && !source.columns
      ? { source, name: table.name }
      : null;
  };
  const joined = relation(join);
  if (!joined) return [];
  const options = [];
  const seen = new Set();
  const connect = (child, parent) => {
    const keys = lookup.keys(child.name);
    const childColumns = lookup.columns(child.name);
    const parentColumns = lookup.columns(parent.name);
    if (!keys || !childColumns || !parentColumns) return;
    const has = (rows, name) => rows.some(([column]) => column === name);
    for (const key of keys) {
      if (lookup.table(key.table, true)?.name !== parent.name) continue;
      const primary = parentColumns.filter((row) => row[2] === "1");
      const target =
        key.references ??
        (primary.length === 1 && key.columns.length === 1
          ? [primary[0][0]]
          : null);
      if (
        !target ||
        target.length !== key.columns.length ||
        !key.columns.every((name) => has(childColumns, name)) ||
        !target.every((name) => has(parentColumns, name))
      )
        continue;
      const side = ({ source }, name) =>
        qualifier(source) + "." + quoteName(name, engine);
      const text = key.columns
        .map((name, i) => {
          const pair = [side(child, name), side(parent, target[i])];
          return (child === joined ? pair : pair.reverse()).join(" = ");
        })
        .join(" and ");
      if (seen.has(text)) continue;
      seen.add(text);
      options.push({
        label: text,
        type: "constant",
        detail: "foreign key",
        boost: 90 - options.length,
      });
    }
  };
  for (const source of analysis.sources) {
    if (source === join) continue;
    const other = relation(source);
    // The same name twice without aliases cannot be told apart.
    if (!other || sourceName(source, engine) === sourceName(join, engine))
      continue;
    connect(joined, other);
    connect(other, joined);
  }
  return options;
}
