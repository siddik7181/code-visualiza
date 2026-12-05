// Visualizer: runs any Python code on an input (in Pyodide, in a Web Worker: see worker.js and tracer.py), records every step, and replays
// it as animated pictures: lists with their index pointers, grids, dictionaries, sets, linked lists, trees and graphs, the call stack, the
// tree of calls, the code's own statement tree, and the line that just ran. Nothing is generated: every picture is the real state of the
// program at that step, and every caption is computed from the difference between two steps.

import { compare } from "./leetcode.js";
import { buildStory } from "./story.js";

const STEP_MS = 900; // time per step at 1x
const CELL = 46; // array cell width + gap, px (matches .vz-cell in style.css)
const RANGE_PAIRS = [
  ["lo", "hi"],
  ["low", "high"],
  ["left", "right"],
  ["l", "r"],
  ["start", "end"],
  ["begin", "end"],
];
/** A list's index variables, with the other end of each window: a sliding window's `left` only moves (left += 1, left = seen[ch] + 1)
 * and is never used as an index, but it's the window's edge as much as `right` is. Also slow with fast. */
export function windowEnds(names, ints) {
  const out = [...names];
  for (const [a, b] of [...RANGE_PAIRS, ["slow", "fast"]])
    for (const [x, y] of [
      [a, b],
      [b, a],
    ])
      if (out.includes(x) && !out.includes(y) && ints.has(y)) out.push(y);
  return out;
}

// ---------------------------------------------------------------- Python (one Web Worker, shared; it runs off the page's thread)
/** @type {{ worker: Worker, warm: Record<string, boolean>, waiting: Map<string, (d: any) => void> } | null} */
let box = null; // warm: which languages have run once (the first run of each loads its engine)
function worker() {
  if (box) return box;
  const w = new Worker("worker.js", { type: "module" });
  box = { worker: w, warm: {}, waiting: new Map() };
  const b = box;
  w.onmessage = ({ data }) => {
    const done = b.waiting.get(data.id);
    b.waiting.delete(data.id);
    done?.(data);
  };
  // the worker couldn't start (Pyodide didn't load) or crashed (out of memory): fail what's waiting and start fresh next time
  w.onerror = (e) => {
    e.preventDefault();
    kill(b);
    for (const done of b.waiting.values())
      done({ error: "The code runner couldn't start, or ran out of memory. Press play to try again." });
    b.waiting.clear();
  };
  return box;
}
/** whether a language's engine has started (its first run loads it) */
export const isWarm = (lang: string) => !!box?.warm[lang];
function kill(b) {
  b.worker.terminate();
  if (box === b) box = null;
}
export function ask(msg: any): Promise<any> {
  const b = worker();
  const id = `${Date.now()}-${Math.random()}`;
  // the first call of a language also loads its engine: Python's download (slow on phones), C++'s compiler (~100 MB: slow on the web build)
  const limit = b.warm[msg.lang] ? 20000 : msg.lang === "cpp" ? 180000 : 60000;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      b.waiting.delete(id);
      kill(b); // a run that never ends (an endless loop in a builtin) is stopped by throwing the worker away
      reject(new Error(`It ran for more than ${limit / 1000} seconds and was stopped. Try a smaller input.`));
    }, limit);
    b.waiting.set(id, (d) => {
      clearTimeout(t);
      if (d.error) return reject(new Error(d.error));
      b.warm[msg.lang] = true;
      resolve(JSON.parse(d.json));
    });
    b.worker.postMessage({ id, ...msg });
  });
}

// h("div.card", {onclick}, child, ...) — builds DOM via textContent, so data is never parsed as HTML.
function h(sel: string, props?: Record<string, any>, ...kids: any[]) {
  const [tag, ...cls] = sel.split(".");
  const e = Object.assign(document.createElement(tag || "div"), props);
  if (cls.length) e.className = cls.join(" ");
  e.append(...kids.flat().filter(Boolean)); // drops null/false so `cond && node` works
  return e;
}
const svgEl = (tag) => document.createElementNS("http://www.w3.org/2000/svg", tag);
// the frame of a script's top level is "<module>" in Python; people call it the global frame
const fnName = (fn) => (fn === "<module>" ? "global" : fn);

// ---------------------------------------------------------------- values
// How values and operations are written: Python's way or JavaScript's. Module-wide, set from each trace (the panel shows one at a time).
const SYNTAX = {
  python: {
    js: false,
    none: "None",
    yes: "True",
    no: "False",
    push: "append",
    unshift: "appendleft",
    shift: "popleft",
    drop: "remove",
    del: "del",
    names: {},
  },
  javascript: {
    js: true,
    none: "null",
    yes: "true",
    no: "false",
    push: "push",
    unshift: "unshift",
    shift: "shift",
    drop: "delete",
    del: "delete",
    names: { list: "Array", dict: "Object", set: "Set" },
  },
  cpp: {
    none: "nullptr",
    yes: "true",
    no: "false",
    push: "push_back",
    unshift: "push_front",
    shift: "pop_front",
    drop: "erase",
    del: "erase",
    emptySet: "{}",
    names: { list: "vector", dict: "map", set: "set" },
  },
};
let SYN: {
  js?: boolean;
  none: string;
  yes: string;
  no: string;
  push: string;
  unshift: string;
  shift: string;
  drop: string;
  del: string;
  emptySet?: string;
  names: Record<string, string>;
} = SYNTAX.python;
export const setLanguage = (lang: string) => (SYN = SYNTAX[lang] || SYNTAX.python);
export const isRef = (v: any): v is { r: any } => v != null && typeof v === "object" && "r" in v;
export const objOf = (v, heap) => (isRef(v) ? heap[v.r] : null);
// A key of a dict, as shown and as compared with a variable. A JavaScript object's keys are strings (seen[2] is seen["2"]): shown bare,
// so the key 2 and a variable holding 2 match.
const keyOf = (k, o, heap) => (SYN.js && o && o.t === "dict" && !o.cls && k !== null && typeof k !== "object" ? String(k) : fmt(k, heap));
export function fmt(v, heap, depth = 0) {
  if (v === null || v === undefined) return SYN.none;
  if (v === true) return SYN.yes;
  if (v === false) return SYN.no;
  if (typeof v === "number") return Number.isInteger(v) ? String(v) : String(+v.toFixed(4));
  if (typeof v === "string") return `'${v}'`;
  if ("x" in v) return v.x;
  const o = heap[v.r];
  if (!o) return "…";
  if (depth > 2) return o.t === "dict" ? "{…}" : o.t === "obj" ? o.cls : "[…]";
  const items = (xs, n) =>
    xs
      .slice(0, 8)
      .map((x) => fmt(x, heap, depth + 1))
      .join(", ") + (n > 8 ? ", …" : "");
  switch (o.t) {
    case "list":
      return `[${items(o.v, o.n)}]`;
    case "tuple":
      return `(${items(o.v, o.n)}${o.n === 1 ? "," : ""})`;
    case "deque":
      return `deque([${items(o.v, o.n)}])`;
    case "set":
      return SYN.js ? `Set {${items(o.v, o.n)}}` : o.n ? `{${items(o.v, o.n)}}` : SYN.emptySet || "set()";
    case "dict": {
      const map = SYN.js && o.cls === "Map";
      const body = o.kv
        .slice(0, 6)
        .map(([k, x]) => `${depth ? fmt(k, heap, depth + 1) : keyOf(k, o, heap)}${map ? " => " : ": "}${fmt(x, heap, depth + 1)}`)
        .join(", ");
      return `${map ? "Map " : ""}{${body}${o.n > 6 ? ", …" : ""}}`;
    }
    case "obj":
      return nodeLabel(o, heap) !== null ? `${o.cls}(${nodeLabel(o, heap)})` : o.cls;
    default:
      return o.repr;
  }
}
// A tuple inside a heap/stack/queue item, kept short: (3, 'a') -> 3,a
const itemText = (v, heap) => {
  const o = objOf(v, heap);
  return o && o.t === "tuple" && o.v.every(primitive) ? o.v.map((x) => cellText(x, heap)).join(",") : cellText(v, heap);
};
const INTERVAL_NAME = /interval|meeting|range|segment|span|booking|event|slot|schedule/i;
const RESULT_NAME = /^(res|out|ans|result|merged|answer)$/i;
// [[start, end], ...] with start <= end, named like intervals (or the result of a function that has intervals)
function isIntervals(o, heap, name, vars) {
  if (!o || o.t !== "list" || !o.v.length) return false;
  const pairs = o.v.map((x) => objOf(x, heap));
  if (!pairs.every((p) => p && p.v.length === 2 && p.v.every((y) => typeof y === "number") && p.v[0] <= p.v[1])) return false;
  return INTERVAL_NAME.test(name) || (RESULT_NAME.test(name) && vars.some(([k]) => INTERVAL_NAME.test(k)));
}
// Inside a cell a one-character string is shown bare ('#' -> #), like a board.
const cellText = (v, heap) => (typeof v === "string" && v.length === 1 ? v : fmt(v, heap));
const attr = (o, name) => (o && o.a ? (o.a.find((x) => x[0] === name) || [])[1] : undefined);
const hasAttr = (o, name) => !!(o && o.a && o.a.some((x) => x[0] === name));
function nodeLabel(o, heap) {
  for (const k of ["val", "value", "data", "key"])
    if (hasAttr(o, k) && !isRef(attr(o, k))) return fmt(attr(o, k), heap).replace(/^'(.*)'$/, "$1");
  if (hasAttr(o, "k") && hasAttr(o, "v")) return `${fmt(attr(o, "k"), heap)}:${fmt(attr(o, "v"), heap)}`;
  const prim = o.a && o.a.find(([, x]) => !isRef(x) && x !== null);
  return prim ? fmt(prim[1], heap).replace(/^'(.*)'$/, "$1") : null;
}
/** A result as LeetCode prints it (JSON): numbers, strings, booleans, null and lists as they are; a linked list as its values; a binary
 * tree in level order (null for a missing child, none at the end). undefined when it can't be told (a dict, a list cut short, a cycle). */
export function toJSON(v, heap, depth = 0) {
  if (v === null || v === undefined) return null;
  if (typeof v !== "object") return v;
  const o = isRef(v) ? heap[v.r] : null;
  if (!o || depth > 30) return undefined;
  const val = (n) => toJSON(attr(n, "val") ?? attr(n, "value") ?? null, heap, depth + 1);
  if (["list", "tuple", "deque", "set"].includes(o.t)) {
    if (o.n !== undefined && o.n !== o.v.length) return undefined;
    const out = o.v.map((x) => toJSON(x, heap, depth + 1));
    return out.includes(undefined) ? undefined : out;
  }
  if (o.t !== "obj") return undefined;
  if (hasAttr(o, "left") || hasAttr(o, "right")) {
    const out = [],
      q = [v],
      seen = new Set();
    while (q.length) {
      const x = q.shift();
      if (!isRef(x)) {
        out.push(null);
        continue;
      }
      if (seen.has(x.r) || !heap[x.r]) return undefined;
      seen.add(x.r);
      out.push(val(heap[x.r]));
      q.push(attr(heap[x.r], "left") ?? null, attr(heap[x.r], "right") ?? null);
    }
    while (out.length && out[out.length - 1] === null) out.pop();
    return out.includes(undefined) ? undefined : out;
  }
  if (hasAttr(o, "next")) {
    const out = [],
      seen = new Set();
    for (let x = v; isRef(x); x = attr(heap[x.r], "next")) {
      if (seen.has(x.r) || !heap[x.r]) return undefined;
      seen.add(x.r);
      out.push(val(heap[x.r]));
    }
    return out.includes(undefined) ? undefined : out;
  }
  return undefined;
}
const LINKS = ["next", "prev", "random", "left", "right", "neighbors", "children", "parent"];
const isNode = (o) => !!(o && o.t === "obj" && o.a.some(([k]) => LINKS.includes(k)));
const primitive = (v) => !isRef(v);

const GRAPH_NAME = /^(adj|adjacency|graph|g|neighbors|nbrs|children|tree|edges_of|out|succ)$/i;
// A neighbour in an adjacency list: a node (3, 'B'), or a (node, weight) pair. [node, weight or null], or null when it's neither.
function neighbour(y, heap) {
  if (primitive(y)) return [y, null];
  const p = objOf(y, heap);
  return p && (p.t === "tuple" || p.t === "list") && p.v.length === 2 && p.v.every(primitive) ? [p.v[0], fmt(p.v[1], heap)] : null;
}
/** A list of lists (or dict of lists) whose items are all nodes of it, or (node, weight) pairs: an adjacency list, drawn as a graph.
 * { nodes: [key], edges: [[from, to, weight or null]] }, the nodes named as the dict's keys are (keyOf), or null. */
export function adjacency(o, heap, name) {
  if (o.t === "dict") {
    if (!GRAPH_NAME.test(name) || !o.kv.length) return null;
    const keys = o.kv.map(([k]) => keyOf(k, o, heap));
    const edges = [];
    for (const [k, x] of o.kv) {
      const l = objOf(x, heap);
      if (!l || !["list", "set", "tuple"].includes(l.t)) return null;
      for (const y of l.v) {
        const nb = neighbour(y, heap);
        if (!nb) return null;
        edges.push([keyOf(k, o, heap), keyOf(nb[0], o, heap), nb[1]]);
      }
    }
    const all = [...new Set([...keys, ...edges.map((e) => e[1])])];
    return all.length <= 24 ? { nodes: all, edges } : null;
  }
  if (o.t !== "list" || !o.v.length || o.v.length > 24) return null;
  const rows = o.v.map((x) => objOf(x, heap));
  const inside = (y) => Number.isInteger(y) && y >= 0 && y < o.v.length;
  if (!rows.every((r) => r && ["list", "set", "tuple"].includes(r.t))) return null;
  const nbs = rows.map((r) => r.v.map((y) => neighbour(y, heap)));
  if (!nbs.every((r) => r.every((nb) => nb && inside(nb[0])))) return null;
  const weighted = nbs.some((r) => r.some((nb) => nb[1] !== null));
  const rect = rows.every((r) => r.v.length === rows[0].v.length);
  if (rect && !weighted && !GRAPH_NAME.test(name)) return null; // equal rows are a table (edges, a board), not a graph
  const nodes = o.v.map((_, i) => String(i));
  return { nodes, edges: nbs.flatMap((r, i) => r.map(([y, w]) => [String(i), String(y), w])) };
}
/** Places for a graph's nodes, in layers: a graph without cycles flows down from its sources (each node a layer below everything that
 * points at it, as a topological order does); any other graph, or a weighted one (`byDistance`: a shortest-path problem), is laid out by
 * distance from its sources or its first node (a BFS's levels). In a layer, nodes sit under the middle of their neighbours above.
 * Returns { pos: Map(node -> [x, y]), W, H, layer: Map(node -> layer) }. */
export function layered(nodes: any[], edges: any[], byDistance = false, gapX = 58, gapY = 74) {
  const out = new Map<any, any[]>(nodes.map((id) => [id, []])),
    both = new Map<any, Set<any>>(nodes.map((id) => [id, new Set()]));
  const indeg = new Map<any, number>(nodes.map((id) => [id, 0]));
  for (const [a, b] of edges)
    if (out.has(a) && out.has(b) && a !== b) {
      out.get(a).push(b);
      indeg.set(b, indeg.get(b) + 1);
      both.get(a).add(b);
      both.get(b).add(a);
    }
  const pairs = new Set(edges.map(([a, b]) => `${a}>${b}`));
  const undirected = edges.every(([a, b]) => a === b || pairs.has(`${b}>${a}`));
  const layer = new Map();
  if (!undirected && !byDistance) {
    // Kahn's order: each node one layer below the lowest node pointing at it
    const left = new Map(indeg),
      todo = nodes.filter((id) => !left.get(id));
    todo.forEach((id) => layer.set(id, 0));
    while (todo.length) {
      const a = todo.shift();
      for (const b of out.get(a)) {
        layer.set(b, Math.max(layer.get(b) ?? 0, layer.get(a) + 1));
        left.set(b, left.get(b) - 1);
        if (!left.get(b)) todo.push(b);
      }
    }
    if (layer.size < nodes.length) layer.clear(); // a cycle: by distance instead
  }
  if (!layer.size)
    for (const start of [...(undirected ? [] : nodes.filter((id) => !indeg.get(id))), ...nodes]) {
      if (layer.has(start)) continue;
      layer.set(start, 0);
      const q = [start];
      while (q.length) {
        const a = q.shift();
        for (const b of undirected ? both.get(a) : out.get(a))
          if (!layer.has(b)) {
            layer.set(b, layer.get(a) + 1);
            q.push(b);
          }
      }
    }
  const rows = [];
  for (const id of nodes) (rows[layer.get(id)] ||= []).push(id);
  const at = new Map();
  rows.forEach((row) => row.forEach((id, j) => at.set(id, j - row.length / 2)));
  // under the middle of the neighbours above (twice, so the second pass sees the first's order)
  for (let pass = 0; pass < 2; pass++)
    rows.forEach((row, L) => {
      if (!L) return;
      const mid = (id) => {
        const up = [...both.get(id)].filter((x) => layer.get(x) < L).map((x) => at.get(x));
        return up.length ? up.reduce((a, b) => a + b, 0) / up.length : at.get(id);
      };
      row.sort((a, b) => mid(a) - mid(b));
      row.forEach((id, j) => at.set(id, j - row.length / 2));
    });
  const wide = Math.max(1, ...rows.map((r) => r?.length || 0));
  const W = wide * gapX + 24,
    pos = new Map();
  rows.forEach((row, L) => row.forEach((id, j) => pos.set(id, [W / 2 + (j - (row.length - 1) / 2) * gapX, 30 + L * gapY])));
  return { pos, W, H: (rows.length - 1) * gapY + 56, layer };
}

// What kind of picture a value gets.
export function kindOf(v: any, heap: any, ptrs?: any, name = "") {
  if (typeof v === "string") return ptrs && ptrs.length && v.length <= 64 ? "chars" : "scalar";
  const o = objOf(v, heap);
  if (!o) return "scalar";
  if ((o.t === "list" || o.t === "dict") && adjacency(o, heap, name)) return "graph";
  if (o.t === "list" || o.t === "tuple" || o.t === "deque") {
    if (
      o.v.length &&
      o.v.every((x) => {
        const r = objOf(x, heap);
        return r && (r.t === "list" || r.t === "tuple") && r.v.every(primitive);
      }) &&
      o.v.length <= 30
    ) {
      const w = objOf(o.v[0], heap).v.length;
      if (w > 0 && w <= 30 && o.v.every((x) => objOf(x, heap).v.length === w)) return "grid";
    }
    if (o.v.length && o.v.every((x) => isNode(objOf(x, heap)))) return "nodes";
    if (
      o.v.length &&
      o.v.every((x) => {
        const r = objOf(x, heap);
        return r && ["list", "tuple", "set"].includes(r.t);
      })
    )
      return "rows";
    return "array";
  }
  if (o.t === "dict") return "dict";
  if (o.t === "set") return "set";
  if (isNode(o)) return "nodes";
  if (o.t === "obj") return "obj";
  return "scalar";
}

// Whether a list of equal-length lists is a table (a DP table, a board) rather than a collection of items (the permutations found so far):
// a table is indexed as one, `x[r][c]`. The object counts when any call on the stack indexes it under its name there (a board handed to a
// dfs helper), and the name counts when any function indexes it (a dp a nested helper fills in, before that helper is first called).
export function isRefGridInStack(ref, stack, pointers: Record<string, any>, name = "") {
  if (name && Object.values(pointers || {}).some((p) => p?.grid?.[name])) return true;
  return stack.some((f) => {
    const grid = (pointers || {})[f.fn]?.grid;
    return !!grid && f.loc.some(([n, v]) => isRef(v) && v.r === ref && grid[n]);
  });
}

// The variables of a frame, with `self` (`this`) opened up into self.<attribute> (so a design class shows its own lists and maps).
export function variables(frame, heap) {
  const out = [];
  for (const [name, v] of frame.loc) {
    const o = objOf(v, heap);
    if ((name === "self" || name === "this") && o && o.t === "obj" && !isNode(o)) {
      for (const [k, x] of o.a) out.push([`self.${k}`, x]);
    } else out.push([name, v]);
  }
  return out;
}

// Works out a lookup expression from the tracer (["-", ["n", "target"], ["n", "x"]]) with the frame's current numbers; null if it can't.
export function evaluate(e, ints, frame = null, heap = null) {
  if (!e) return null;
  if (e[0] === "n") return ints.has(e[1]) ? ints.get(e[1]) : null;
  if (e[0] === "c") return e[1];
  if (e[0] === "neg") {
    const v = evaluate(e[1], ints, frame, heap);
    return v === null ? null : -v;
  }
  if (e[0] === "len") {
    // ["len", varname]: return the length of a list or string
    if (!frame || !heap) return null;
    const varEntry = frame.loc.find(([name]) => name === e[1]);
    if (!varEntry) return null;
    const val = varEntry[1];
    if (typeof val === "string") return val.length;
    if (!isRef(val)) return null;
    const obj = heap[val.r];
    if (!obj || !obj.v) return null;
    return obj.v.length;
  }
  if (e[0] === "sub") {
    // ["sub", varname, index_expr]: look up varname as a list, evaluate index_expr, return the element
    if (!frame || !heap) return null;
    const listName = e[1];
    const idxExpr = e[2];
    // Find the variable in the frame
    const varEntry = frame.loc.find(([name]) => name === listName);
    if (!varEntry) return null;
    const listVal = varEntry[1];
    // Check if it's a reference to a list
    if (!isRef(listVal)) return null;
    const listObj = heap[listVal.r];
    if (!listObj || (listObj.t !== "list" && listObj.t !== "deque")) return null;
    // Evaluate the index expression
    const idx = evaluate(idxExpr, ints, frame, heap);
    if (idx === null || !Number.isInteger(idx)) return null;
    // Handle negative indexes
    const actualIdx = idx < 0 ? listObj.v.length + idx : idx;
    if (actualIdx < 0 || actualIdx >= listObj.v.length) return null;
    // Return the value at that index (must be an integer)
    const elem = listObj.v[actualIdx];
    return typeof elem === "number" && Number.isInteger(elem) ? elem : null;
  }
  const a = evaluate(e[1], ints, frame, heap),
    b = evaluate(e[2], ints, frame, heap);
  if (a === null || b === null) return null;
  switch (e[0]) {
    case "+":
      return a + b;
    case "-":
      return a - b;
    case "*":
      return a * b;
    case "//":
      return b === 0 ? null : Math.floor(a / b);
    case "%":
      return b === 0 ? null : ((a % b) + b) % b;
  }
  return null;
}

/** A tested condition (the tracer's `conds[k]` and a step's `cond`) with the values its operands had put in: "a[j] > a[j + 1]" ->
 * "5 > 1". An operand stays as written when its value is long, or when it wasn't worked out (an and / or stopped before it). null when
 * no value would show. */
export function condValues(c, cond, heap) {
  const got = new Map(cond.o);
  let out = "",
    last = 0,
    shown = false;
  [...c.ops.entries()]
    .sort((x, y) => x[1].a - y[1].a)
    .forEach(([k, op]) => {
      if (!got.has(k) || op.a < last) return;
      const v = fmt(got.get(k), heap);
      if (v.length > 14 || v === c.t.slice(op.a, op.b)) return;
      out += c.t.slice(last, op.a) + v;
      last = op.b;
      shown = true;
    });
  return shown ? (out + c.t.slice(last)).replace(/\s+/g, " ") : null;
}
// ---------------------------------------------------------------- small DOM helpers (views update in place, so changes can animate)
const el = (tag: string, cls?: string, text?: string) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
};
const flash = (e, cls = "chg") => {
  e.classList.remove(cls);
  void e.offsetWidth; // restart the animation
  e.classList.add(cls);
};
const fit = (e, text) => {
  e.classList.toggle("long", text.length > 3 && text.length <= 6);
  e.classList.toggle("xlong", text.length > 6);
  e.title = text.length > 3 ? text : "";
};

/** One character of a picture's small labels (pointer names, the names over nodes: 12px monospace, so every character is as wide), in
 * px: measured once, from the page's own styles, the first time a picture is on the page (until then, about what it is). */
let labelCh = 0;
function labelWidth(text: string, near: HTMLElement) {
  if (!labelCh && near.isConnected) {
    const probe = el("div", "vz-ptr");
    probe.style.visibility = "hidden";
    const t = el("span", "", "0".repeat(40));
    probe.append(t);
    near.append(probe);
    labelCh = t.getBoundingClientRect().width / 40;
    probe.remove();
  }
  return text.length * (labelCh || 7.3) + 4; // (+ the label's own padding)
}
const PTR_ROW = 16; // a pointer label's row under a list (matches .vz-ptr's line height)
const NAME_ROW = 15; // a row of names over a node (.vz-nl)
/** The names over nodes (.vz-nl, `head, slow`), lifted a row at a time until each clears the ones placed before it: the rows each node's
 * names need (`items`: the node's centre, its top, its names). Returns node id -> row. */
function stackNames(items: { id: any; x: number; top: number; text: string }[], near: HTMLElement) {
  const placed = [],
    row = new Map();
  for (const it of [...items].sort((a, b) => a.top - b.top || a.x - b.x)) {
    if (!it.text) continue;
    const w = labelWidth(it.text, near),
      lo = it.x - w / 2,
      hi = it.x + w / 2;
    let L = 0;
    const box = (n) => [it.top - 17 - n * NAME_ROW, it.top - 1 - n * NAME_ROW];
    while (L < 4 && placed.some((q) => !(hi + 4 <= q.lo || lo >= q.hi + 4) && box(L)[0] < q.b && box(L)[1] > q.t)) L++;
    const [t, b] = box(L);
    placed.push({ lo, hi, t, b });
    row.set(it.id, L);
  }
  return row;
}

// A row of cells: lists, tuples, deques and indexed strings. Index pointers slide under the cells.
class ArrayView {
  el: HTMLElement;
  cells: HTMLElement;
  ptrs: HTMLElement;
  brackets: HTMLElement;
  ptrEls: Map<string, HTMLElement>;
  prev: any[];
  ghost: HTMLElement | null;
  constructor() {
    this.el = el("div", "vz-arr");
    this.cells = el("div", "vz-cells");
    this.ptrs = el("div", "vz-ptrs");
    this.brackets = el("div", "vz-brackets");
    this.el.append(this.cells, this.ptrs, this.brackets);
    this.ptrEls = new Map();
    this.prev = [];
    this.ghost = null;
  }
  // bars: draw numbers as bar heights (sorting); `nums` are the numeric values, or null when the list isn't all numbers. `marks`: the cells
  // the test that ran compared (cmp), the two it just swapped (swp), the ones the line that ran read (rd) and wrote (wr), the ones of a
  // table the code fills that it hasn't written yet (unfilled), and the ones whose index is in another list (held: a monotonic stack of
  // indexes). `sorted`: runs [from, to] of items already where they'll be once sorted (a bracket under them). `bad`: an index past the
  // end the line that failed looked up ({ at, text }): a "?" slot after the last item, with the lookup's expression pointing at it.
  update(items, ptrs, animate, nums = null, bars = false, meta = [], marks = {}, sorted = [], bad = null) {
    const cells = this.cells;
    this.ghost?.remove();
    this.ghost = null;
    this.el.classList.toggle("bars", bars && !!nums);
    while (cells.children.length < items.length) {
      const c = el("div", "vz-cell");
      c.append(el("span", "vz-v"), el("span", "vz-i", String(cells.children.length)), el("i", "vz-bar"));
      if (animate) c.classList.add("enter");
      cells.append(c);
    }
    while (cells.children.length > items.length) cells.lastElementChild.remove();
    const swapped = animate ? swapOf(this.prev, items) : null;
    const top = nums ? Math.max(1e-9, ...nums.map(Math.abs)) : 1;
    // map cell index to variable names pointing at it (for hover linking)
    const cellVars = new Map();
    for (const p of ptrs) if (!p.probe && !p.meta) cellVars.set(p.idx, [...(cellVars.get(p.idx) || []), p.name]);
    items.forEach((text, i) => {
      const c = cells.children[i] as HTMLElement,
        v = c.firstChild as HTMLElement;
      if (nums) {
        c.style.setProperty("--h", String(Math.max(0.04, Math.abs(nums[i]) / top)));
        c.classList.toggle("neg", nums[i] < 0);
      }
      if (v.textContent !== text) {
        v.textContent = text;
        fit(v, text);
        if (animate && this.prev.length) flash(c);
      }
      for (const m of MARKS) c.classList.toggle(m, !!marks[m]?.has(i));
      c.title = whyOf(marks, i);
      // add data-var for hover linking if a variable points at this cell
      if (cellVars.has(i)) c.dataset.var = cellVars.get(i).join(" ");
      else delete c.dataset.var;
    });
    if (swapped) {
      const [i, j] = swapped;
      for (const [a, b] of [
        [i, j],
        [j, i],
      ]) {
        const c = cells.children[a] as HTMLElement;
        c.style.transition = "none";
        c.style.transform = `translateX(${(b - a) * CELL}px)`;
        void c.offsetWidth;
        c.style.transition = "";
        c.style.transform = "";
      }
    }
    if (bad) {
      this.ghost = el("div", "vz-cell ghost");
      this.ghost.append(el("span", "vz-v", "?"), el("span", "vz-i", String(bad.at)));
      cells.append(this.ghost);
      ptrs = [...ptrs.filter((p) => p.idx < items.length), { name: bad.text, idx: items.length, bad: true }];
    }
    this.brackets.replaceChildren(
      ...sorted.map(([a, b]) => {
        const e = el("span", "vz-sorted", "sorted ✓");
        e.style.left = `${a * CELL}px`;
        e.style.width = `${(b - a + 1) * CELL - 4}px`;
        return e;
      }),
    );
    // Pointers, under their cells. The names at one index share its arrow (listed under it, a row each). A name wider than its cell
    // stays inside the picture (moved along, its arrow still under the cell), and names that would run into their neighbours' go down
    // a row, with a line from their arrow up to the cell (placed clear of the other names: only when a wide name covers the cell does
    // the line pass behind it).
    const groups = new Map<number, any[]>();
    for (const p of [...ptrs, ...meta]) groups.set(p.idx, [...(groups.get(p.idx) || []), p]);
    const room = Math.max(cells.children.length, ...[...groups.keys()].map((k) => k + 1)) * CELL - 4;
    const placed = [];
    const seen = new Set();
    let rows = 0;
    for (const [idx, ps] of [...groups].sort((a, b) => a[0] - b[0])) {
      const w = Math.max(...ps.map((p) => labelWidth(p.name, this.el))),
        cx = idx * CELL + 21;
      let lo = cx - w / 2,
        hi = cx + w / 2;
      if (lo < 0) [lo, hi] = [0, w];
      else if (hi > room && w <= room) [lo, hi] = [room - w, room];
      // the first row where the names are clear of the others (or in other rows), this one's line clear of the names above it, and the
      // names clear of lines going past them. When a wide name covers this cell, no row below it keeps the line clear: then the first row
      // where the names are apart, the line passing behind the name above (names are drawn over the lines of the rows under them)
      const apart = (q, L) => hi + 4 <= q.lo || lo >= q.hi + 4 || L + ps.length <= q.L || L >= q.L + q.n;
      const clear = (q, L) =>
        apart(q, L) && (!L || cx < q.lo - 2 || cx > q.hi + 2 || q.L >= L) && (!q.L || q.cx < lo - 2 || q.cx > hi + 2 || L >= q.L);
      const last = Math.max(0, ...placed.map((q) => q.L + q.n)); // (apart from all of them there, at the latest)
      let L = 0;
      while (L < last && !placed.every((q) => clear(q, L))) L++;
      if (!placed.every((q) => clear(q, L))) for (L = 0; !placed.every((q) => apart(q, L));) L++;
      placed.push({ lo, hi, L, n: ps.length, cx });
      rows = Math.max(rows, L + ps.length);
      ps.forEach((p, r) => {
        let e = this.ptrEls.get(p.name);
        if (!e) {
          e = el("div", "vz-ptr");
          e.append(el("i"), el("span", "", p.name));
          e.style.transform = `translateX(${p.idx * CELL}px) translateY(${(L + r) * PTR_ROW}px)`;
          this.ptrs.append(e);
          this.ptrEls.set(p.name, e);
        }
        e.style.transform = `translateX(${p.idx * CELL}px) translateY(${(L + r) * PTR_ROW}px)`;
        e.style.setProperty("--dx", `${Math.round((lo + hi) / 2 - cx)}px`);
        e.style.setProperty("--stem", `${r ? 0 : L * PTR_ROW}px`);
        e.style.zIndex = String(50 - L - r); // (a name over the lines of the rows under it)
        e.classList.toggle("follow", r > 0); // (listed under the first name at its index: the arrow is that one's)
        e.classList.toggle("past", p.idx >= items.length && !p.bad);
        e.classList.toggle("bad", !!p.bad);
        e.classList.toggle("probe", !!p.probe);
        e.classList.toggle("meta", !!p.meta);
        // add data-var for hover linking (skip probes and meta pointers)
        if (!p.probe && !p.meta) e.dataset.var = p.name;
        else delete e.dataset.var;
        seen.add(p.name);
      });
    }
    for (const [name, e] of this.ptrEls)
      if (!seen.has(name)) {
        e.remove();
        this.ptrEls.delete(name);
      }
    this.ptrs.style.height = `${rows * PTR_ROW + 6}px`;
    this.prev = items;
  }
}
// The marks on a list's or a grid's cells. What the line that ran touched (cmp, swp, rd, wr) is the one accent colour; the rest are quiet
// (dashed, shaded, faded), and a cell's tooltip says what a quiet mark means.
/** the widest value (in ch, capped) each variable chip has shown this run: its room only grows */
const chipRoom = new WeakMap();
/** the key of a call's one picture of its nodes (lists, trees) in its views (the others are keyed by their variable) */
const NODES = "#nodes";
const MARKS = ["cmp", "swp", "rd", "wr", "unfilled", "held", "path", "seen", "front", "slice"];
const QUIET = {
  unfilled: "not written yet",
  held: "held",
  path: "where a caller is",
  seen: "seen",
  front: "waiting",
  slice: "passed to the call",
};
// what a cell's quiet marks mean (marks.why names some after the variable: "in stack")
const whyOf = (marks, k) =>
  Object.keys(QUIET)
    .filter((m) => marks[m]?.has(k))
    .map((m) => marks.why?.[m] || QUIET[m])
    .join(" · ");
export function swapOf(a, b) {
  if (a.length !== b.length) return null;
  const ch = a.map((x, i) => (x !== b[i] ? i : -1)).filter((i) => i >= 0);
  return ch.length === 2 && a[ch[0]] === b[ch[1]] && a[ch[1]] === b[ch[0]] ? ch : null;
}
/** Detects if `callee` is a contiguous slice of `caller` (same values in order). Returns [start, end) indices in caller, or null. */
export function sliceOf(caller, callee) {
  if (!callee.length || callee.length > caller.length) return null;
  for (let i = 0; i <= caller.length - callee.length; i++) {
    if (caller.slice(i, i + callee.length).every((x, j) => x === callee[j])) return [i, i + callee.length];
  }
  return null;
}
/** Splits a call's arguments at top-level commas, respecting brackets, parens, and strings. Returns array of arg strings. */
export function splitArgs(callText) {
  const args = [];
  let depth = 0,
    inStr = null,
    start = 0;
  for (let i = 0; i < callText.length; i++) {
    const c = callText[i],
      prev = callText[i - 1];
    if (inStr) {
      if (c === inStr && prev !== "\\") inStr = null;
    } else if (c === '"' || c === "'" || c === "`") {
      inStr = c;
    } else if (c === "(" || c === "[" || c === "{") {
      depth++;
    } else if (c === ")" || c === "]" || c === "}") {
      depth--;
    } else if (c === "," && depth === 0) {
      args.push(callText.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (start < callText.length) args.push(callText.slice(start).trim());
  return args;
}
/** The text between the parentheses of the first call to `fn` on a line (`merge_sort(a[:len(a) // 2])` -> `a[:len(a) // 2]`), brackets and
 * strings inside it included; null when the line makes no such call. */
export function callArgs(line, fn) {
  const re = new RegExp(`(?<!\\w)${fn.replace(/[$]/g, "\\$")}\\s*\\(`, "g");
  for (const m of line.matchAll(re)) {
    let depth = 1,
      quote = null;
    const start = m.index + m[0].length;
    for (let i = start; i < line.length; i++) {
      const c = line[i];
      if (quote) {
        if (c === quote && line[i - 1] !== "\\") quote = null;
      } else if (c === '"' || c === "'" || c === "`") quote = c;
      else if ("([{".includes(c)) depth++;
      else if (")]}".includes(c) && --depth === 0) return line.slice(start, i);
    }
  }
  return null;
}
/** A line with the calls it made put in as their values, in order (`return fib(n - 1) + fib(n - 2)`, with ["1", "?"] ->
 * `return 1 + ?`): `calls` are the calls made ({ fn }), `vals` their values. null when the line doesn't show those calls one by one. */
export function fillCalls(line, calls, vals) {
  let out = "",
    at = 0;
  for (const [k, c] of calls.entries()) {
    const fn = c.fn.split(".").pop().replace(/[$]/g, "\\$");
    const m = new RegExp(`(?<![\\w.])(?:(?:self|this)\\.)?${fn}\\s*\\(`).exec(line.slice(at));
    if (!m) return null;
    const start = at + m.index;
    let end = -1,
      depth = 0,
      quote = null;
    for (let j = start + m[0].length - 1; j < line.length && end < 0; j++) {
      const ch = line[j];
      if (quote) {
        if (ch === quote && line[j - 1] !== "\\") quote = null;
      } else if (ch === '"' || ch === "'" || ch === "`") quote = ch;
      else if ("([{".includes(ch)) depth++;
      else if (")]}".includes(ch) && --depth === 0) end = j + 1;
    }
    if (end < 0) return null;
    out += line.slice(at, start) + vals[k];
    at = end;
  }
  return out + line.slice(at);
}
/** Parses a slice expression. Returns {name, lo, hi} or null. Python: name[lo:hi], JS: name.slice(lo, hi). */
export function parseSlice(arg, isJs) {
  if (isJs) {
    const m = arg.match(/^(\w+)\.slice\((.*)\)$/);
    if (!m) return null;
    const [lo, hi] = splitArgs(m[2]);
    return { name: m[1], lo: lo || "0", hi: hi || null };
  } else {
    const m = arg.match(/^(\w+)\[(.*?):(.*?)\]$/);
    if (!m) return null;
    return { name: m[1], lo: m[2] || "0", hi: m[3] || null };
  }
}
/** Evaluates a slice bound expression (lo or hi) given the caller's integer variables and list length. Returns number or null. */
export function evalBound(expr, ints, len, name = "") {
  if (expr === null || expr === undefined) return len;
  expr = expr.trim();
  if (expr === "") return 0;
  if (/^\d+$/.test(expr)) return +expr;
  if (/^-\d+$/.test(expr)) return len + +expr;
  if (ints.has(expr)) return ints.get(expr);
  const lenPat = /^len\((\w+)\)$|^(\w+)\.length$/;
  const m = expr.match(lenPat);
  if (m && (m[1] || m[2]) === name) return len; // (the length of the list being sliced: a[0:len(a)])
  const add = expr.match(/^(\w+)\s*\+\s*(\d+)$/);
  if (add && ints.has(add[1])) return ints.get(add[1]) + +add[2];
  const sub = expr.match(/^(\w+)\s*-\s*(\d+)$/);
  if (sub && ints.has(sub[1])) return ints.get(sub[1]) - +sub[2];
  return null;
}

// A table: lists of equal-length lists (DP tables, boards, matrices). The current cell and its row/column are marked, and `marks` (sets
// of "r,c", see ArrayView). `axes`: what each row / column stands for ({ rows, cols }: a DP table over two strings has a letter per row).
class GridView {
  el: HTMLElement;
  prev: any[];
  h: number;
  w: number;
  axesKey: string;
  cells: HTMLElement[][];
  constructor() {
    this.el = el("div", "vz-grid");
    this.prev = [];
  }
  update(rows, cur, animate, marks = {}, axes = null, curVars = null) {
    const h = rows.length,
      w = rows[0] ? rows[0].length : 0;
    const axesKey = JSON.stringify(axes);
    if (this.h !== h || this.w !== w || this.axesKey !== axesKey) {
      this.el.replaceChildren();
      this.el.style.gridTemplateColumns = `minmax(18px, auto) repeat(${w}, minmax(26px, auto))`;
      // a header: the index, and what the row / column stands for
      const head = (k, label) => {
        const e = el("span", "vz-gh");
        e.append(el("i", "", String(k)));
        if (label) e.append(el("b", "", label));
        return e;
      };
      this.el.append(el("span", "vz-gh"));
      for (let c = 0; c < w; c++) this.el.append(head(c, axes?.cols?.[c]));
      this.cells = [];
      for (let r = 0; r < h; r++) {
        this.el.append(head(r, axes?.rows?.[r]));
        this.cells.push([]);
        for (let c = 0; c < w; c++) {
          const e = el("span", "vz-gc");
          this.el.append(e);
          this.cells[r].push(e);
        }
      }
      this.el.classList.toggle("axes", !!axes);
      this.h = h;
      this.w = w;
      this.axesKey = axesKey;
      this.prev = [];
    }
    rows.forEach((row, r) =>
      row.forEach((text, c) => {
        const e = this.cells[r][c];
        if (e.textContent !== text) {
          e.textContent = text;
          fit(e, text);
          if (animate && this.prev.length) flash(e);
        }
        e.classList.toggle("cur", !!cur && cur[0] === r && cur[1] === c);
        e.classList.toggle("line", !!cur && (cur[0] === r || cur[1] === c) && !(cur[0] === r && cur[1] === c));
        for (const m of MARKS) e.classList.toggle(m, !!marks[m]?.has(`${r},${c}`));
        e.title = [text.length > 6 ? text : "", whyOf(marks, `${r},${c}`)].filter(Boolean).join(" · ");
        // add data-var for hover linking if this is the current cell
        if (curVars && cur && cur[0] === r && cur[1] === c) e.dataset.var = curVars.join(" ");
        else delete e.dataset.var;
      }),
    );
    this.prev = rows;
  }
}

// A key the line about to run looks for and won't find (`x in seen` that comes out false): a dashed row / chip at the end, so the miss is
// seen as plainly as a hit. (The views take the old ones out first, so they never count as one of their items.)
function showMissing(box, keys, make) {
  for (const k of keys) box.append(make(k));
}
// Key -> value rows; new keys slide in, changed values flash, the key being looked at is marked.
class DictView {
  el: HTMLElement;
  rows: Map<string, HTMLElement>;
  prev: Map<string, string>;
  keyWidth: number;
  constructor() {
    this.el = el("div", "vz-dict");
    this.rows = new Map();
    this.prev = new Map(); // previous key-value pairs
    this.keyWidth = 0;
  }
  update(pairs, hot, animate, missing = [], hotVars = []) {
    this.el.querySelectorAll(":scope > .miss").forEach((e) => e.remove());
    // one key column for all the rows, as wide as the longest key (up to 16 characters; a longer one is cut short, its tooltip has it):
    // it only grows, so the values don't move as keys come and go
    const widest = Math.min(16, Math.max(0, ...pairs.map(([k]) => k.length), ...missing.map((k) => String(k).length)));
    if (widest > this.keyWidth) {
      this.keyWidth = widest;
      this.el.style.setProperty("--vz-kw", `${widest}ch`);
    }
    const seen = new Set();
    // map hot keys to their variable names
    const keyToVars = new Map();
    hotVars.forEach(({ key, varName }) => keyToVars.set(key, [...(keyToVars.get(key) || []), varName]));
    const current = new Map<string, string>(pairs);
    pairs.forEach(([k, v], i) => {
      let row = this.rows.get(k);
      const isNew = !row;
      const changed = !isNew && this.prev.has(k) && this.prev.get(k) !== v;
      if (!row) {
        row = el("div", "vz-kv");
        row.append(el("span", "vz-k", k), el("span", "vz-val"));
        if (k.length > 16) (row.firstChild as HTMLElement).title = k;
        if (animate) row.classList.add("enter");
        this.rows.set(k, row);
      }
      const val = row.lastChild;
      if (val.textContent !== v) {
        const first = val.textContent === "";
        val.textContent = v;
        if (animate && !first) flash(row);
      }
      // Persistent mark for new keys or changed values
      row.classList.toggle("wr", this.prev.size > 0 && (isNew || changed));
      row.classList.toggle("hot", hot.has(k));
      // add data-var to hot rows for hover linking
      if (keyToVars.has(k)) row.dataset.var = keyToVars.get(k).join(" ");
      else delete row.dataset.var;
      if (this.el.children[i] !== row) this.el.insertBefore(row, this.el.children[i] || null);
      seen.add(k);
    });
    for (const [k, row] of this.rows)
      if (!seen.has(k)) {
        row.remove();
        this.rows.delete(k);
      }
    if (!pairs.length) this.el.replaceChildren(el("span", "vz-empty", "empty"));
    else this.el.querySelector(".vz-empty")?.remove();
    showMissing(this.el, missing, (k) => {
      const row = el("div", "vz-kv miss");
      row.append(el("span", "vz-k", k), el("span", "vz-val", "not there"));
      return row;
    });
    this.prev = current;
  }
}

// Set members as chips.
class SetView {
  el: HTMLElement;
  items: Map<string, HTMLElement>;
  prev: Set<string>;
  constructor() {
    this.el = el("div", "vz-set");
    this.items = new Map();
    this.prev = new Set(); // previous members
  }
  update(items, animate, hot = new Set(), missing = []) {
    this.el.querySelectorAll(":scope > .miss").forEach((e) => e.remove());
    const seen = new Set();
    const current = new Set<string>(items);
    items.forEach((t, i) => {
      let c = this.items.get(t);
      const isNew = !c;
      if (!c) {
        c = el("span", "vz-chip", t);
        if (animate) c.classList.add("enter");
        this.items.set(t, c);
      }
      // Persistent mark for newly added members
      c.classList.toggle("wr", this.prev.size > 0 && isNew);
      c.classList.toggle("hot", hot.has(t));
      if (this.el.children[i] !== c) this.el.insertBefore(c, this.el.children[i] || null);
      seen.add(t);
    });
    for (const [t, c] of this.items)
      if (!seen.has(t)) {
        c.remove();
        this.items.delete(t);
      }
    if (!items.length) this.el.replaceChildren(el("span", "vz-empty", "empty"));
    else this.el.querySelector(".vz-empty")?.remove();
    showMissing(this.el, missing, (k) => el("span", "vz-chip miss", `${k}?`));
    this.prev = current;
  }
}

/** A fresh id for a picture's arrowhead marker: url(#id) finds the document's first element with the id, so two pictures sharing one would
 * both use the first's (which may be in a caller's card that's hidden, or gone). */
let markerSeq = 0;
const markerId = () => `vz-arrow-${++markerSeq}`;

// A heap (a list the code passes to heapq): the same list drawn as the binary tree it stands for (children of i at 2i+1, 2i+2),
// with the list itself underneath. The smallest item is always at the top.
class HeapView {
  el: HTMLElement;
  tree: HTMLElement;
  svg: SVGSVGElement;
  arr: ArrayView;
  nodes: HTMLElement[];
  prev: any[];
  constructor() {
    this.el = el("div", "vz-heap");
    this.tree = el("div", "vz-nodes");
    this.svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.svg.classList.add("vz-links");
    this.tree.append(this.svg);
    this.arr = new ArrayView();
    this.el.append(this.tree, this.arr.el);
    this.nodes = [];
    this.prev = []; // previous items
  }
  update(items, ptrs, animate) {
    const n = items.length,
      levels = Math.max(1, Math.ceil(Math.log2(n + 1))),
      W = Math.max(2 ** (levels - 1) * 44, 80),
      R = 17;
    const pos = items.map((_, i) => {
      const lv = Math.floor(Math.log2(i + 1)),
        k = i + 1 - 2 ** lv;
      return [((k + 0.5) * W) / 2 ** lv, lv * 52 + 24];
    });
    this.tree.style.width = n ? `${W}px` : "0";
    this.tree.style.height = n ? `${levels * 52 + 6}px` : "0";
    this.svg.setAttribute("width", String(W));
    this.svg.setAttribute("height", String(levels * 52 + 6));
    this.svg.innerHTML = items
      .map((_, i) =>
        i ? `<path class="vz-link" d="M${pos[(i - 1) >> 1][0]},${pos[(i - 1) >> 1][1] + R} L${pos[i][0]},${pos[i][1] - R}"/>` : "",
      )
      .join("");
    while (this.nodes.length < n) {
      const e = el("div", "vz-node");
      e.append(el("span", "vz-nv"));
      if (animate) e.classList.add("enter");
      this.tree.append(e);
      this.nodes.push(e);
    }
    while (this.nodes.length > n) this.nodes.pop().remove();
    const hot = new Set(ptrs.map((p) => p.idx));
    // Find items that moved or were added (simple heuristic: items not in prev or at different positions)
    const changed = new Set();
    if (this.prev.length > 0) {
      items.forEach((text, i) => {
        if (i >= this.prev.length || this.prev[i] !== text) {
          // Item at position i either didn't exist before or has a different value
          const prevIdx = this.prev.indexOf(text);
          if (prevIdx < 0 || prevIdx !== i) changed.add(i);
        }
      });
    }
    items.forEach((text, i) => {
      const e = this.nodes[i];
      e.style.transform = `translate(${pos[i][0] - 17}px, ${pos[i][1] - 17}px)`; // (the node is 34px: centred on its place)
      if (e.firstChild.textContent !== text) {
        if (e.firstChild.textContent && animate) flash(e);
        e.firstChild.textContent = text;
      }
      e.title = text;
      // Mark items that were added or moved
      e.classList.toggle("wr", changed.has(i));
      e.classList.toggle("hot", hot.has(i) || i === 0);
    });
    this.arr.update(items, ptrs, animate);
    this.prev = items.slice();
  }
}

// A stack (a list used with append and pop()): a column with the top at the top; pushes slide in, pops slide out.
class StackView {
  el: HTMLElement;
  items: HTMLElement[];
  prev: any[];
  constructor() {
    this.el = el("div", "vz-stack");
    this.items = [];
    this.prev = []; // previous items
  }
  update(items, animate) {
    const prevLen = this.prev.length;
    while (this.items.length > items.length) {
      const e = this.items.pop();
      if (animate) {
        e.classList.add("leave");
        setTimeout(() => e.remove(), 260);
      } else e.remove();
    }
    while (this.items.length < items.length) {
      const e = el("div", "vz-sitem");
      e.append(el("span", "vz-v"), el("span", "vz-si", String(this.items.length)));
      if (animate) e.classList.add("enter");
      this.el.prepend(e); // the newest item is on top
      this.items.push(e);
    }
    items.forEach((text, i) => {
      const e = this.items[i];
      if (e.firstChild.textContent !== text) {
        if (e.firstChild.textContent && animate) flash(e);
        e.firstChild.textContent = text;
        e.title = text;
      }
      // Persistent mark for newly pushed items
      const isNew = prevLen > 0 && i >= prevLen;
      e.classList.toggle("wr", isNew);
      e.classList.toggle("top", i === items.length - 1);
    });
    this.el.classList.toggle("empty", !items.length);
    this.prev = items.slice();
  }
}

// [start, end] pairs on a number line, each interval in the first lane where it doesn't overlap another.
class IntervalsView {
  el: HTMLElement;
  axis: HTMLElement;
  bars: Map<number, HTMLElement>;
  constructor() {
    this.el = el("div", "vz-ivl");
    this.axis = el("div", "vz-axis");
    this.el.append(this.axis);
    this.bars = new Map();
  }
  update(pairs, hot, animate) {
    const lo = Math.min(...pairs.map((p) => p[0])),
      hi = Math.max(...pairs.map((p) => p[1]));
    const span = Math.max(1, hi - lo),
      scale = Math.max(6, Math.min(40, 340 / span));
    const x = (v) => (v - lo) * scale + 8;
    const lanes = [];
    const order = pairs.map((p, i) => [p, i]).sort((a, b) => a[0][0] - b[0][0] || a[0][1] - b[0][1]);
    const laneOf = new Map();
    for (const [[a, b], i] of order) {
      let l = lanes.findIndex((end) => end < a);
      if (l < 0) l = lanes.push(-Infinity) - 1;
      lanes[l] = b;
      laneOf.set(i, l);
    }
    this.el.style.width = `${x(hi) + 30}px`;
    this.el.style.height = `${lanes.length * 26 + 30}px`;
    const step = span <= 20 ? 1 : Math.ceil(span / 10);
    this.axis.replaceChildren();
    for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
      const t = el("span", "vz-tick", String(v));
      t.style.left = `${x(v)}px`;
      this.axis.append(t);
    }
    const seen = new Set();
    pairs.forEach(([a, b], i) => {
      let bar = this.bars.get(i);
      if (!bar) {
        bar = el("div", "vz-ival");
        if (animate) bar.classList.add("enter");
        this.el.append(bar);
        this.bars.set(i, bar);
      }
      const text = `${a}–${b}`;
      if (bar.textContent !== text) {
        if (bar.textContent && animate) flash(bar);
        bar.textContent = text;
        bar.title = text; // (a short interval's bar cuts its text short)
      }
      bar.style.transform = `translate(${x(a)}px, ${laneOf.get(i) * 26}px)`;
      bar.style.width = `${Math.max(18, (b - a) * scale)}px`;
      bar.classList.toggle("hot", hot.has(i));
      seen.add(i);
    });
    for (const [i, bar] of this.bars)
      if (!seen.has(i)) {
        bar.remove();
        this.bars.delete(i);
      }
  }
}

// A number used with bit operators (&, |, ^, <<, >>, ~), drawn as its bits; bits that changed flash.
class BitsView {
  el: HTMLElement;
  width: number;
  prev: number | null;
  constructor() {
    this.el = el("div", "vz-bits");
    this.width = 4;
    this.prev = null;
  }
  update(n, animate) {
    const neg = n < 0,
      m = Math.abs(n);
    this.width = Math.max(this.width, m.toString(2).length); // never shrinks during a run, so bits keep their place
    const bits = m.toString(2).padStart(this.width, "0");
    if (this.el.children.length !== this.width + 1) {
      this.el.replaceChildren(el("span", "vz-sign"));
      for (let k = this.width - 1; k >= 0; k--) {
        const b = el("span", "vz-bit");
        b.append(el("span", "vz-v"), el("span", "vz-i", String(k)));
        this.el.append(b);
      }
    }
    this.el.firstChild.textContent = neg ? "−" : "";
    [...bits].forEach((bit, j) => {
      const b = this.el.children[j + 1];
      if (b.firstChild.textContent !== bit) {
        if (animate && this.prev !== null) flash(b);
        b.firstChild.textContent = bit;
      }
      b.classList.toggle("one", bit === "1");
    });
    this.prev = n;
  }
}

// Lists of lists that aren't a table (buckets, adjacency): one row per index, its items as chips.
class RowsView {
  el: HTMLElement;
  rows: { el: HTMLElement; text: string | null }[];
  constructor() {
    this.el = el("div", "vz-rows");
    this.rows = [];
  }
  update(rows, hot, animate) {
    while (this.rows.length < rows.length) {
      const r = el("div", "vz-row");
      r.append(el("span", "vz-ri", String(this.rows.length)), el("span", "vz-rv"));
      if (animate) r.classList.add("enter");
      this.el.append(r);
      this.rows.push({ el: r, text: null });
    }
    while (this.rows.length > rows.length) this.rows.pop().el.remove();
    rows.forEach((items, i) => {
      const r = this.rows[i];
      const text = items.join("|");
      if (r.text !== text) {
        (r.el.lastChild as HTMLElement).replaceChildren(
          ...(items.length ? items.map((t) => el("span", "vz-chip", t)) : [el("span", "vz-empty", "empty")]),
        );
        if (animate && r.text !== null) flash(r.el);
        r.text = text;
      }
      r.el.classList.toggle("hot", hot.has(i));
    });
  }
}

// A graph from an adjacency list, in layers (see layered()): directed arrows (plain lines when both directions exist), weights on the
// edges. Marked: the nodes variables are at (their names above), the nodes in a visited set (seen) and in a queue / stack / heap (front),
// a number kept per node (dist, indegree) under it, and the edge the code is looking at (from a node to the neighbour its loop is on).
class GraphView {
  el: HTMLElement;
  svg: SVGElement;
  nodeEls: Map<any, HTMLElement>;
  arrow = markerId();
  /** room kept above the top layer, and left of the leftmost nodes, for the names over them (a row each when they're stacked): it only
   * grows, so the nodes never shift */
  padY = 0;
  padX = 0;
  constructor() {
    this.el = el("div", "vz-nodes vz-graph");
    this.svg = svgEl("svg");
    this.svg.classList.add("vz-links");
    this.svg.innerHTML = `<defs><marker id="${this.arrow}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z"/></marker></defs>`;
    this.el.append(this.svg);
    this.nodeEls = new Map();
  }
  update({ nodes, edges }, labels, animate, { seen = new Set(), front = new Set(), notes = new Map(), edge = null } = {}) {
    const R = 16;
    const {
      pos,
      W: w,
      H: h,
      layer,
    } = layered(
      nodes,
      edges,
      edges.some((e) => e[2] !== null && e[2] !== undefined),
    );
    // names that would run into each other go up a row, and the graph moves down to keep room for the highest (the top layer's names
    // were above the picture's edge)
    const nameRow = stackNames(
      nodes.map((id) => ({ id, x: pos.get(id)[0], top: pos.get(id)[1] - 17, text: (labels.get(id) || []).join(", ") })),
      this.el,
    );
    this.padY = Math.max(this.padY, ...nodes.map((id) => (nameRow.has(id) ? 20 - (pos.get(id)[1] - 17) + nameRow.get(id) * NAME_ROW : 0)));
    const half = (id) => (labels.get(id)?.length ? labelWidth(labels.get(id).join(", "), this.el) / 2 : 0);
    this.padX = Math.max(this.padX, ...nodes.map((id) => Math.ceil(half(id) - pos.get(id)[0] + 2)));
    for (const [id, [x, y]] of pos) pos.set(id, [x + this.padX, y + this.padY]);
    const H = h + this.padY,
      W = Math.max(w + this.padX, ...nodes.map((id) => Math.ceil(pos.get(id)[0] + half(id) + 2)));
    this.el.style.width = `${W}px`;
    this.el.style.height = `${H}px`;
    this.svg.setAttribute("width", String(W));
    this.svg.setAttribute("height", String(H));
    const set = new Set(edges.map(([a, b]) => `${a}>${b}`));
    const drawn = new Set();
    const items = [];
    for (const [a, b, w] of edges) {
      if (!pos.has(a) || !pos.has(b) || a === b || drawn.has(`${a}>${b}`)) continue;
      const both = set.has(`${b}>${a}`);
      drawn.add(`${a}>${b}`);
      if (both) drawn.add(`${b}>${a}`);
      const [x1, y1] = pos.get(a),
        [x2, y2] = pos.get(b);
      const dx = x2 - x1,
        dy = y2 - y1,
        d = Math.hypot(dx, dy) || 1;
      const sx = x1 + (dx / d) * R,
        sy = y1 + (dy / d) * R,
        ex = x2 - (dx / d) * (R + 2),
        ey = y2 - (dy / d) * (R + 2);
      // an edge inside a layer, or across more than one, bends (so it doesn't run through the nodes between): up, or out to the side
      const span = Math.abs(layer.get(a) - layer.get(b));
      const side = x2 >= x1 ? 1 : -1;
      const bend = span === 1 ? 0 : span === 0 ? -Math.min(46, 14 + Math.abs(dx) / 4) : side * (10 + 16 * span);
      const mx = (sx + ex) / 2 + (span > 1 ? bend : 0),
        my = (sy + ey) / 2 + (span === 0 ? bend : 0);
      const p = svgEl("path");
      p.setAttribute("class", "vz-link");
      p.setAttribute("d", bend ? `M${sx},${sy} Q${mx},${my} ${ex},${ey}` : `M${sx},${sy} L${ex},${ey}`);
      if (!both) p.setAttribute("marker-end", `url(#${this.arrow})`);
      const on = !!edge && ((edge[0] === a && edge[1] === b) || (both && edge[0] === b && edge[1] === a));
      p.classList.toggle("cur", on);
      items.push(p);
      if (w !== null && w !== undefined) {
        // the weight beside the edge's middle (on a bent edge, the curve's middle), off the line
        const t = svgEl("text");
        t.setAttribute("class", `vz-ew${on ? " cur" : ""}`);
        const cx = bend ? (sx + ex) / 4 + mx / 2 : (sx + ex) / 2,
          cy = bend ? (sy + ey) / 4 + my / 2 : (sy + ey) / 2;
        t.setAttribute("x", String(cx + (-dy / d) * 9));
        t.setAttribute("y", String(cy + (dx / d) * 9 + 3.5));
        t.textContent = w;
        items.push(t);
      }
    }
    this.svg.querySelectorAll(".vz-link, .vz-ew").forEach((p) => p.remove());
    this.svg.append(...items);
    const keep = new Set();
    for (const id of nodes) {
      let e = this.nodeEls.get(id);
      if (!e) {
        e = el("div", "vz-node");
        e.append(el("span", "vz-nv", id.replace(/^'(.*)'$/, "$1")), el("div", "vz-nl"), el("div", "vz-gn"));
        e.title = id;
        if (animate) e.classList.add("enter");
        this.el.append(e);
        this.nodeEls.set(id, e);
      }
      const [x, y] = pos.get(id);
      e.style.transform = `translate(${x - 17}px, ${y - 17}px)`; // (the node is 34px: centred on its place, where the edges end)
      const names = labels.get(id) || [];
      e.children[1].textContent = names.join(", ");
      (e.children[1] as HTMLElement).style.setProperty("--lv", String(nameRow.get(id) || 0));
      // add data-var to label and node for hover linking
      if (names.length) {
        (e.children[1] as HTMLElement).dataset.var = names.join(" ");
        e.dataset.var = names.join(" ");
      } else {
        delete (e.children[1] as HTMLElement).dataset.var;
        delete e.dataset.var;
      }
      const note = notes.get(id) ?? "";
      if (e.children[2].textContent !== note) {
        if (animate && e.children[2].textContent) flash(e.children[2]);
        e.children[2].textContent = note;
      }
      e.classList.toggle("hot", names.length > 0);
      e.classList.toggle("seen", seen.has(id));
      e.classList.toggle("front", front.has(id));
      keep.add(id);
    }
    for (const [id, e] of this.nodeEls)
      if (!keep.has(id)) {
        e.remove();
        this.nodeEls.delete(id);
      }
  }
}

// Linked lists, trees and graphs: nodes as circles, links as arrows, and the variables pointing at a node above it.
// Node places are kept between steps (a node never jumps around), so relinking (reversing a list) is seen as arrows turning.
class NodesView {
  el: HTMLElement;
  svg: SVGSVGElement;
  nodeEls: Map<any, HTMLElement>;
  /** a list's nodes in the order they're drawn, every node seen this run (one not drawn now keeps its place for when it's back) */
  order: any[];
  /** nodes placed while linked to nothing (a dummy head before its .next is set): placed again, by their neighbour, once linked */
  floating: Set<any>;
  /** room kept left of the first node for the names above it (`self.head`), and above the top nodes for their names (a row each when
   * they're stacked): it only grows, so the nodes never shift */
  padX = 0;
  padY = 0;
  arrow = markerId();
  constructor() {
    this.el = el("div", "vz-nodes");
    this.svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.svg.classList.add("vz-links");
    this.svg.innerHTML = `<defs><marker id="${this.arrow}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z"/></marker></defs>`;
    this.el.append(this.svg);
    this.nodeEls = new Map();
    this.order = [];
    this.floating = new Set();
  }
  /** A list's places: kept between steps, so relinking (reversing a list) is seen as arrows turning. Nodes the list hasn't had are placed
   * in their own order (from a list's first node along .next, so a list that shows up whole, or is first seen at its end, reads in order),
   * each next to the node it links to: after the node whose .next it is, else before its own .next (a list built from its tail, a dummy
   * head, a node inserted in the middle), else at the end. Returns node id -> its place. */
  place(ids: any[], heap: any) {
    const live = new Set(ids);
    const nextOf = (id) => {
      const v = attr(heap[id], "next");
      return isRef(v) && live.has(v.r) && v.r !== id ? v.r : null;
    };
    const prevs = new Map<any, any[]>(); // node -> the nodes whose .next it is (two, where a cycle comes back)
    for (const id of ids) if (nextOf(id) !== null) prevs.set(nextOf(id), [...(prevs.get(nextOf(id)) || []), id]);
    const linked = (id) => nextOf(id) !== null || prevs.has(id);
    const want = new Set(ids.filter((id) => !this.order.includes(id) || (this.floating.has(id) && linked(id))));
    const todo = [];
    const walk = (id) => {
      for (; id !== null && want.has(id); id = nextOf(id)) {
        want.delete(id);
        todo.push(id);
      }
    };
    for (const id of ids) if (!prevs.has(id)) walk(id);
    for (const id of ids) walk(id); // (a cycle: from where it was found)
    for (const id of todo) {
      if (this.order.includes(id)) this.order.splice(this.order.indexOf(id), 1);
      const pv = (prevs.get(id) || []).find((x) => this.order.includes(x)),
        nx = nextOf(id);
      let at = this.order.length;
      if (pv !== undefined) at = this.order.indexOf(pv) + 1;
      else if (nx !== null && this.order.includes(nx)) at = this.order.indexOf(nx);
      this.order.splice(at, 0, id);
      if (linked(id)) this.floating.delete(id);
      else this.floating.add(id);
    }
    return new Map(this.order.filter((id) => live.has(id)).map((id, k) => [id, k]));
  }
  update(roots, heap, labels, animate, path = new Set()) {
    // every node reachable from the roots
    const ids = [],
      seen = new Set(),
      todo = [...roots];
    while (todo.length && ids.length < 60) {
      const id = todo.shift();
      if (seen.has(id) || !heap[id] || heap[id].t !== "obj") continue;
      seen.add(id);
      ids.push(id);
      for (const k of LINKS) {
        const v = attr(heap[id], k);
        if (isRef(v)) {
          const o = heap[v.r];
          if (o && o.t === "list") {
            for (const x of o.v) if (isRef(x)) todo.push(x.r);
          } else todo.push(v.r);
        }
      }
    }
    const tree = ids.some((id) => hasAttr(heap[id], "left") || hasAttr(heap[id], "right"));
    const graph = !tree && ids.some((id) => hasAttr(heap[id], "neighbors") || hasAttr(heap[id], "children"));
    const pos = new Map();
    const R = 18;
    if (tree) {
      // in-order position across, depth down
      let x = 0;
      const depth = new Map();
      const visit = (id, d, guard) => {
        if (!id || guard.has(id) || !heap[id]) return;
        guard.add(id);
        const l = attr(heap[id], "left"),
          r = attr(heap[id], "right");
        visit(isRef(l) && l.r, d + 1, guard);
        depth.set(id, d);
        pos.set(id, [x++ * 40 + 24, d * 58 + 34]);
        visit(isRef(r) && r.r, d + 1, guard);
      };
      // from the tree's own root: a node no other node has as a child (a variable may point into the tree before its root does, as when
      // a tree is built from its leaves up); then any other root (a cycle)
      const below = new Set();
      for (const id of ids)
        for (const k of ["left", "right"]) {
          const c = attr(heap[id], k);
          if (isRef(c)) below.add(c.r);
        }
      const guard = new Set();
      for (const r of [...ids.filter((id) => !below.has(id)), ...roots]) if (!guard.has(r)) visit(r, 0, guard);
      ids.forEach((id) => !pos.has(id) && pos.set(id, [x++ * 40 + 24, 34]));
    } else if (graph) {
      const n = ids.length,
        rad = Math.max(50, n * 14);
      ids.forEach((id, i) =>
        pos.set(id, [
          rad + 30 + rad * Math.cos((2 * Math.PI * i) / n - Math.PI / 2),
          rad + 34 + rad * Math.sin((2 * Math.PI * i) / n - Math.PI / 2),
        ]),
      );
    }
    const slot = tree || graph ? new Map() : this.place(ids, heap);
    if (!tree && !graph) for (const [id, k] of slot) pos.set(id, [k * 64 + 26, 56]);
    // the names above a node are centred on it: a long one over the first node would run out of the picture's left edge (and its box
    // clips it), so the nodes move right by what the widest such name needs
    const nameHalf = (id) => (labels.get(id)?.length ? labelWidth(labels.get(id).join(", "), this.el) / 2 : 0);
    this.padX = Math.max(this.padX, ...ids.map((id) => Math.ceil(nameHalf(id) - pos.get(id)[0] + 2)));
    if (this.padX > 0) for (const [id, [x, y]] of pos) pos.set(id, [x + this.padX, y]);
    // names that would run into each other (`head` and `slow, fast` on neighbours) go up a row; the nodes move down to keep room for the
    // highest names
    const nameRow = stackNames(
      ids.map((id) => ({ id, x: pos.get(id)[0], top: pos.get(id)[1] - R, text: (labels.get(id) || []).join(", ") })),
      this.el,
    );
    this.padY = Math.max(this.padY, ...ids.map((id) => (nameRow.has(id) ? 20 - (pos.get(id)[1] - R) + nameRow.get(id) * NAME_ROW : 0)));
    if (this.padY > 0) for (const [id, [x, y]] of pos) pos.set(id, [x, y + this.padY]);
    // links. A tree's and a graph's are straight; a list's go straight to the next place, and otherwise arc out of the row so they never
    // run through the nodes between: a link forward past other nodes under the row, one back (to the left: a reversed list) over it, a
    // prev / random link (dashed) under it; the farther it goes, the higher the arc, so two arcs don't lie on top of each other
    const paths = [];
    let under = 0; // how far the arcs under a list's row reach below its nodes
    for (const id of ids) {
      const [x1, y1] = pos.get(id);
      for (const k of LINKS) {
        const v = attr(heap[id], k);
        const targets = isRef(v) ? (heap[v.r] && heap[v.r].t === "list" ? heap[v.r].v.filter(isRef).map((x) => x.r) : [v.r]) : [];
        for (const t of targets) {
          if (!pos.has(t)) continue;
          const [x2, y2] = pos.get(t);
          const dashed = k === "random" || k === "prev" || k === "parent";
          const cls = `vz-link ${dashed ? "dash" : ""}`;
          const arrow = graph && k === "neighbors" ? "" : `url(#${this.arrow})`;
          const places = tree || graph ? 0 : slot.get(t) - slot.get(id);
          if (t === id) {
            // (a node that links to itself: a loop over it)
            paths.push(
              `<path class="${cls}" d="M${x1 - 8},${y1 - R + 2} C${x1 - 24},${y1 - R - 28} ${x1 + 24},${y1 - R - 28} ${x1 + 8},${y1 - R + 2}" marker-end="${arrow}"/>`,
            );
            continue;
          }
          if (tree || graph || (places === 1 && !dashed)) {
            const dx = x2 - x1,
              dy = y2 - y1,
              d = Math.hypot(dx, dy) || 1;
            const sx = x1 + (dx / d) * R,
              sy = y1 + (dy / d) * R,
              ex = x2 - (dx / d) * (R + 2),
              ey = y2 - (dy / d) * (R + 2);
            paths.push(`<path class="${cls}" d="M${sx},${sy} L${ex},${ey}" marker-end="${arrow}"/>`);
            continue;
          }
          const below = dashed || places > 1;
          const lift = 24 + 8 * Math.min(Math.abs(places) - 1, 4); // (the control point's distance from the row: the arc reaches half of it)
          const edge = below ? R : -R;
          if (below) under = Math.max(under, lift / 2);
          paths.push(
            `<path class="${cls}" d="M${x1},${y1 + edge} Q${(x1 + x2) / 2},${y1 + edge + (below ? lift : -lift)} ${x2},${y2 + edge}" marker-end="${arrow}"/>`,
          );
        }
      }
    }
    const W = Math.max(...[...pos.values()].map((p) => p[0]), ...ids.map((id) => pos.get(id)[0] + nameHalf(id) - 16), 0) + 34,
      H = Math.max(...[...pos.values()].map((p) => p[1]), 0) + (tree || graph ? 30 : Math.max(46, R + under + 8));
    this.el.style.width = `${W}px`;
    this.el.style.height = `${H}px`;
    this.svg.setAttribute("width", String(W));
    this.svg.setAttribute("height", String(H));
    this.svg.querySelectorAll(".vz-link").forEach((p) => p.remove());
    this.svg.insertAdjacentHTML("beforeend", paths.join(""));
    // nodes
    const keep = new Set();
    for (const id of ids) {
      let n = this.nodeEls.get(id);
      const text = nodeLabel(heap[id], heap) ?? heap[id].cls;
      if (!n) {
        n = el("div", "vz-node");
        n.append(el("span", "vz-nv"), el("div", "vz-nl"));
        if (animate) n.classList.add("enter");
        this.el.append(n);
        this.nodeEls.set(id, n);
        n.style.transform = `translate(${pos.get(id)[0] - R}px, ${pos.get(id)[1] - R}px)`;
      }
      const v = n.firstChild;
      if (v.textContent !== String(text)) {
        if (v.textContent && animate) flash(n);
        v.textContent = String(text);
      }
      n.style.transform = `translate(${pos.get(id)[0] - R}px, ${pos.get(id)[1] - R}px)`;
      const names = labels.get(id) || [];
      n.lastChild.textContent = names.join(", ");
      (n.lastChild as HTMLElement).style.setProperty("--lv", String(nameRow.get(id) || 0));
      // add data-var to label and node for hover linking
      if (names.length) {
        (n.lastChild as HTMLElement).dataset.var = names.join(" ");
        n.dataset.var = names.join(" ");
      } else {
        delete (n.lastChild as HTMLElement).dataset.var;
        delete n.dataset.var;
      }
      n.classList.toggle("hot", names.length > 0);
      n.classList.toggle("path", !names.length && path.has(id));
      keep.add(id);
    }
    for (const [id, n] of this.nodeEls)
      if (!keep.has(id)) {
        n.remove();
        this.nodeEls.delete(id);
      }
  }
}

// ---------------------------------------------------------------- the call tree (who called whom, and what came back)
export const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
// An exact key for an argument (fmt shortens long lists), or null when it can't be told exactly (a list cut short by the tracer). Objects
// that aren't containers (nodes, a class's instance) are the same argument only when they are the same object.
function argKey(v, heap, depth = 0) {
  if (!isRef(v)) return JSON.stringify(v);
  const o = heap[v.r];
  if (!o || depth > 8) return null;
  if (!["list", "tuple", "deque", "set", "dict"].includes(o.t)) return `#${v.r}`;
  const parts = o.t === "dict" ? o.kv.flat() : o.v;
  if (o.n !== (o.t === "dict" ? o.kv.length : o.v.length)) return null;
  const keys = parts.map((x) => argKey(x, heap, depth + 1));
  return keys.includes(null) ? null : `${o.t}[${keys.join(",")}]`;
}
/** Every call the run made, as a tree built from the trace: { id, fn, label, full, value, call, ret, last, children }. call / ret / last
 * are step numbers (ret is -1 when the call raised instead of returning). The root (id 0) stands for the input, which made the first calls.
 * A recursive function's call with the same arguments as an earlier call, that made calls again (work a memo would skip, not a base case),
 * is a repeat: the calls with those arguments have `rep` (1 for the first, 2 for the second...) and `twins` (all of them, in order). The
 * root has `calls` (all of them), `repeats` (how many calls are repeats) and `saved` (the calls a memo would skip: those under a repeat). */
export function callTree(steps) {
  const root = {
    id: 0,
    label: "run",
    full: "run",
    value: null,
    call: 0,
    ret: -1,
    last: Infinity,
    children: [],
    calls: 0,
    repeats: 0,
    saved: 0,
  };
  const nodes = new Map();
  const same = new Map(); // arguments key -> the calls made with them
  const recursive = new Set(); // functions that called themselves (directly or not)
  steps.forEach((s, i) => {
    s.stack.forEach((f, d) => {
      let n = nodes.get(f.id);
      if (!n) {
        // the arguments are the frame's parameters at its call (its other locals include a closure's outer variables)
        const loc = new Map(f.loc);
        const params = (s.ev === "call" && d === s.stack.length - 1 ? s.params || [] : []).filter((k) => loc.has(k));
        const args = params.filter((k) => k !== "self").map((k) => fmt(loc.get(k), s.heap));
        const name = fnName(f.fn);
        const call = f.fn === "<module>" ? name : `${name}(${args.join(", ")})`;
        const label = f.fn === "<module>" ? name : `${name}(${args.map((a) => clip(a, 16)).join(", ")})`;
        n = { id: f.id, fn: f.fn, label: clip(label, 30), full: call, value: null, call: i, ret: -1, last: i, children: [] };
        (d ? nodes.get(s.stack[d - 1].id) : root).children.push(n);
        nodes.set(f.id, n);
        if (f.fn !== "<module>") root.calls++;
        if (s.stack.slice(0, d).some((g) => g.fn === f.fn)) recursive.add(f.fn);
        const keys = params.map((k) => argKey(loc.get(k), s.heap));
        if (args.length && !keys.includes(null)) {
          const key = `${f.fn}(${keys.join("|")})`;
          same.set(key, [...(same.get(key) || []), n]);
        }
      }
      n.last = i;
    });
    if (s.ev === "return") {
      const n = nodes.get(s.stack[s.stack.length - 1].id);
      n.ret = i;
      n.value = fmt(s.ret, s.heap);
    }
  });
  const skipped = new Set();
  const under = (n) =>
    n.children.forEach((c) => {
      skipped.add(c);
      under(c);
    });
  for (const twins of same.values())
    if (recursive.has(twins[0].fn) && twins.slice(1).some((n) => n.children.length)) {
      twins.forEach((n, k) => Object.assign(n, { rep: k + 1, twins }));
      root.repeats += twins.length - 1;
      twins.slice(1).forEach(under);
    }
  root.saved = skipped.size;
  return root;
}

// ---------------------------------------------------------------- moving through the run (step over, out, to the next loop pass)
const depthAt = (steps, k) => steps[k].stack.length;
const frameAt = (steps, k) => steps[k].stack[steps[k].stack.length - 1]?.id;
/** Step over: the next step at step i's depth or above (the calls its line makes are skipped). */
export function stepOver(steps, i) {
  for (let k = i + 1; k < steps.length; k++) if (depthAt(steps, k) <= depthAt(steps, i)) return k;
  return steps.length - 1;
}
/** Back over: the step before i at its depth or above (back past the calls the line before made). */
export function backOver(steps, i) {
  for (let k = i - 1; k >= 0; k--) if (depthAt(steps, k) <= depthAt(steps, i)) return k;
  return 0;
}
/** Step out: the return of the call step i is in (or, when it raised, the first step back in its caller). */
export function stepOut(steps, i) {
  const d = depthAt(steps, i),
    id = frameAt(steps, i);
  for (let k = i + 1; k < steps.length; k++) {
    if (steps[k].ev === "return" && frameAt(steps, k) === id) return k;
    if (depthAt(steps, k) < d) return k;
  }
  return steps.length - 1;
}
const LOOPS = new Set(["for", "while", "do", "asyncfor"]);
/** The innermost loop (an outline item) around a line, or null. */
function loopAround(outline, line) {
  let found = null;
  const visit = (items) => {
    for (const it of items) {
      if (line < it.l || line > it.e) continue;
      if (LOOPS.has(it.t)) found = it;
      visit(it.c);
    }
  };
  visit(outline || []);
  return found;
}
// the line a loop tests on, once per pass (a do-while tests at its end)
const headerOf = (loop) => (loop.t === "do" ? loop.e : loop.l);
/** The next pass of the innermost loop around step i's line: the next time the same call is back on the loop's line (the last time is
 * when the loop ends). Past the loop when there's none. */
export function nextPass(steps, i, outline) {
  const loop = loopAround(outline, steps[i].line);
  const d = depthAt(steps, i),
    id = frameAt(steps, i);
  if (!loop) return stepOver(steps, i);
  for (let k = i + 1; k < steps.length; k++) {
    const own = frameAt(steps, k) === id;
    if (own && steps[k].ev === "line" && steps[k].line === headerOf(loop)) return k;
    if (depthAt(steps, k) < d || (own && (steps[k].line < loop.l || steps[k].line > loop.e))) return k;
  }
  return steps.length - 1;
}
/** Which pass of the innermost loop around step i's line the same call is on (1 for the first), or 0 when the line isn't in a loop. */
export function loopPass(steps, i, outline) {
  const loop = loopAround(outline, steps[i].line);
  if (!loop || steps[i].ev !== "line") return 0;
  const id = frameAt(steps, i);
  let pass = 0;
  for (let k = i; k >= 0; k--) {
    if (frameAt(steps, k) !== id) {
      if (depthAt(steps, k) < depthAt(steps, i)) break; // (before the call started)
      continue;
    }
    if (steps[k].ev === "call" || steps[k].line < loop.l || steps[k].line > loop.e) break;
    if (steps[k].ev === "line" && steps[k].line === headerOf(loop)) pass++;
  }
  return pass;
}

/** The items of a list of numbers that are where they'll be once it's sorted: a sorted run at the start, each no bigger than anything after
 * it, and a sorted run at the end, each no smaller than anything before it (what bubble, selection and other sorts build up). */
export function settled(nums) {
  const n = nums.length,
    out = new Set();
  if (n < 2) return out;
  const minAfter = [],
    maxBefore = [];
  for (let k = n - 1, m = Infinity; k >= 0; k--) minAfter[k] = m = Math.min(m, nums[k]);
  for (let k = 0, m = -Infinity; k < n; k++) maxBefore[k] = m = Math.max(m, nums[k]);
  for (let k = 0; k < n && (k === 0 || nums[k - 1] <= nums[k]) && nums[k] <= (minAfter[k + 1] ?? Infinity); k++) out.add(k);
  for (let k = n - 1; k >= 0 && (k === n - 1 || nums[k] <= nums[k + 1]) && nums[k] >= (maxBefore[k - 1] ?? -Infinity); k--) out.add(k);
  return out;
}

// ---------------------------------------------------------------- what one structure says about another
// the lists the code uses as a queue, a stack or a heap (what's waiting to be visited)
const frontierNames = (info) => new Set([...(info.queues || []), ...(info.stacks || []), ...(info.heaps || [])]);
/** The items of `name` whose index another list keeps (the tracer's `holds`: temps[stack[-1]]): [that list's name, Set(index)], or null.
 * Its items are indexes, or (index, value) pairs. */
function heldBy(info, name, byName, heap, n) {
  for (const y of info.holds?.[name] || []) {
    const yo = objOf(byName.get(y), heap);
    if (!yo || !["list", "deque"].includes(yo.t)) continue;
    const ix = yo.v.map((x) => (Number.isInteger(x) ? x : objOf(x, heap)?.v?.[0]));
    if (!ix.every(Number.isInteger)) continue;
    return [y, new Set(ix.map((x) => norm(x, n)).filter((x) => x >= 0 && x < n))];
  }
  return null;
}
/** The cells ("r,c") a set / queue holds, when its items are (r, c) pairs (or longer: (r, c, steps)) inside an h × w grid; else null. */
function cellsIn(o, heap, h, w) {
  const out = new Set();
  for (const x of o.v) {
    const t = objOf(x, heap);
    if (!t || !["tuple", "list"].includes(t.t) || t.v.length < 2) return null;
    const [r, c] = t.v;
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || c < 0 || r >= h || c >= w) return null;
    out.add(`${r},${c}`);
  }
  return o.v.length ? out : null;
}
const namesIn = (e) => {
  if (!e) return [];
  if (e[0] === "n") return [e[1]];
  if (e[0] === "c") return [];
  if (e[0] === "len") return [e[1]]; // len(name)
  if (e[0] === "sub") return [e[1], ...namesIn(e[2])]; // sub(name, idx_expr)
  return [...namesIn(e[1]), ...namesIn(e[2])]; // binary ops
};
/** What a DP table's rows and columns stand for: a string the code reads at an index worked out from the row (column) variable alone
 * (a[i - 1] for row i). { rows, cols } (a letter, or "" for a row that stands for none, like the empty prefix), or null. */
export function gridAxes(info, g, byName, h, w) {
  if (!g) return null;
  const axis = (vars, n) => {
    for (const a of info.acc || []) {
      const str = byName.get(a.on),
        used = a.ix ? namesIn(a.ix) : [];
      if (typeof str !== "string" || used.length !== 1 || !vars.includes(used[0])) continue;
      const labels = Array.from({ length: n }, (_, k) => {
        const x = evaluate(a.ix, new Map([[used[0], k]]));
        return x !== null && x >= 0 && x < str.length ? str[x] : "";
      });
      if (labels.some(Boolean)) return labels;
    }
    return null;
  };
  const rows = axis(g[0], h),
    cols = axis(g[1], w);
  return rows || cols ? { rows, cols } : null;
}
// a number kept per node, shown under it
const NOTE_NAME = /^(dist\w*|distance\w*|cost\w*|in_?deg\w*|degree\w*|depth\w*|levels?|colou?rs?|parents?|prev|rank|low|disc|tin|tout)$/i;
/** What the other variables of a frame say about a graph's nodes (see GraphView): { seen, front: Set(node), notes: Map(node -> text),
 * edge: [from, to] or null, legend }. Adds the neighbour a loop is on (`for nxt in graph[node]`) to `labels`. */
export function graphState(g, o, name, vars, heap, info, byName, labels = new Map()) {
  const ids = new Set(g.nodes);
  const nodeOf = (x) => (primitive(x) && ids.has(keyOf(x, o, heap)) ? keyOf(x, o, heap) : null);
  const seen = new Set(),
    front = new Set(),
    notes = new Map(),
    named: { seen?: string; front?: string; note?: string } = {};
  let edge = null;
  for (const [x, [on, k]] of Object.entries<[string, string]>(info.iters || {})) {
    if (on !== name || !byName.has(x) || !byName.has(k)) continue;
    const a = nodeOf(byName.get(k)),
      b = nodeOf(byName.get(x));
    if (a === null || b === null || !g.edges.some(([p, q]) => p === a && q === b)) continue; // (a loop that's over keeps its last value)
    edge = [a, b];
    if (!labels.get(b)?.includes(x)) labels.set(b, [...(labels.get(b) || []), x]);
  }
  const waiting = frontierNames(info);
  const byIndex = g.nodes.every((id) => /^\d+$/.test(id)); // nodes 0..n-1: a list of n can hold one thing per node
  for (const [n2, v2] of vars) {
    const o2 = objOf(v2, heap);
    if (!o2 || n2 === name) continue;
    if (o2.t === "set" && !named.seen && o2.v.length && o2.v.every((x) => nodeOf(x) !== null)) {
      o2.v.forEach((x) => seen.add(nodeOf(x)));
      named.seen = `in ${n2}`;
    } else if (o2.t === "list" && !named.seen && byIndex && o2.v.length >= g.nodes.length && o2.v.every((x) => typeof x === "boolean")) {
      o2.v.forEach((x, k) => x && ids.has(String(k)) && seen.add(String(k)));
      named.seen = n2; // visited = [False] * n
    } else if ((waiting.has(n2) || o2.t === "deque") && !named.front && o2.v) {
      const items = frontItems(o2, heap, nodeOf, (info.heaps || []).includes(n2));
      if (!items) continue;
      items.forEach((k) => front.add(k));
      named.front = `in ${n2}`;
    } else if (!notes.size && NOTE_NAME.test(n2.replace(/^self\./, ""))) {
      if (o2.t === "dict" && o2.kv.length && o2.kv.every(([k, x]) => nodeOf(k) !== null && primitive(x)))
        o2.kv.forEach(([k, x]) => notes.set(nodeOf(k), clip(fmt(x, heap), 6)));
      else if (o2.t === "list" && byIndex && o2.v.length >= g.nodes.length && o2.v.every(primitive))
        o2.v.forEach((x, k) => ids.has(String(k)) && notes.set(String(k), clip(fmt(x, heap), 6)));
      if (notes.size) named.note = `under each node: ${n2}`;
    }
  }
  const legend = [
    ...(named.seen ? [["seen", named.seen]] : []),
    ...(named.front ? [["front", named.front]] : []),
    ...(named.note ? [["note", named.note]] : []),
  ];
  return { seen, front, notes, edge, legend };
}
// The nodes in a queue / stack / heap: its items, or in items that are tuples ((dist, node) in a heap, (node, depth) in a queue) the
// place where every item has a node (the last such place in a heap, where the priority comes first). null when it holds no nodes.
function frontItems(o, heap, nodeOf, isHeap) {
  if (o.v.every((x) => nodeOf(x) !== null)) return o.v.map(nodeOf);
  const ts = o.v.map((x) => objOf(x, heap));
  if (!ts.every((t) => t && (t.t === "tuple" || t.t === "list") && t.v.length)) return null;
  const width = Math.min(...ts.map((t) => t.v.length));
  const cols = [];
  for (let c = 0; c < width; c++) if (ts.every((t) => nodeOf(t.v[c]) !== null)) cols.push(c);
  if (!cols.length) return null;
  const c = isHeap ? cols[cols.length - 1] : cols[0];
  return ts.map((t) => nodeOf(t.v[c]));
}

// ---------------------------------------------------------------- what each line read and wrote (DP's sources, the cell it fills)
const norm = (x, n) => (x < 0 ? x + n : x); // nums[-1]
/** For each step, what the line that ran just before it (in the same call) read and wrote, from the tracer's `acc` table worked out
 * with the values the variables had when the line started: out[i] = { test, list: [{ on, ref, at, text, val, w }] } or null. `at` is
 * the index (3), the cell ("2,3") or the key; `ref` the container's heap id (`s:name` for a string); `val` the item's value then (null
 * when a write makes a new key); `test`: the line was an if / while test (what it compared is shown as such). A line has run once its
 * call is back (the next line, or the return), so a line that makes calls is done when they all are. */
export function lineEffects(steps, pointers) {
  const out = steps.map(() => null);
  const pending = new Map(); // call id -> the step that was about to run a line in it
  steps.forEach((s, i) => {
    const top = s.stack[s.stack.length - 1];
    if (!top) return;
    const k = pending.get(top.id);
    if (k !== undefined) {
      pending.delete(top.id);
      out[i] = accessesAt(steps[k], pointers);
    }
    if (s.ev === "line") pending.set(top.id, i);
  });
  return out;
}
function accessesAt(s, pointers) {
  const top = s.stack[s.stack.length - 1];
  const acc = (pointers?.[top.fn]?.acc || []).filter((a) => a.line === s.line);
  if (!acc.length) return null;
  const vars = variables(top, s.heap);
  const ints = new Map(vars.filter(([, v]) => Number.isInteger(v)));
  const byName = new Map(vars);
  const list = [];
  const seen = new Set();
  for (const a of acc) {
    if (!byName.has(a.on)) continue;
    const v = byName.get(a.on),
      o = objOf(v, s.heap);
    let at, text, val;
    if (a.ix) {
      const x = evaluate(a.ix, ints, top, s.heap);
      if (x === null) continue;
      if (typeof v === "string" || (o && o.v && o.t !== "set")) {
        const items = typeof v === "string" ? [...v] : o.v;
        const k = norm(x, items.length);
        if (k < 0 || k >= items.length) continue;
        at = k;
        text = `${a.on}[${k}]`;
        val = fmt(items[k], s.heap);
      } else if (o && o.t === "dict") {
        at = keyOf(x, o, s.heap);
        text = `${a.on}[${at}]`;
        const kv = o.kv.find(([key]) => keyOf(key, o, s.heap) === at);
        val = kv ? fmt(kv[1], s.heap) : null;
      } else continue;
    } else {
      const r0 = evaluate(a.rc[0], ints, top, s.heap),
        c0 = evaluate(a.rc[1], ints, top, s.heap);
      if (r0 === null || c0 === null || !o || !o.v) continue;
      const r = norm(r0, o.v.length),
        row = objOf(o.v[r], s.heap);
      if (r < 0 || r >= o.v.length || !row || !row.v) continue;
      const c = norm(c0, row.v.length);
      if (c < 0 || c >= row.v.length) continue;
      at = `${r},${c}`;
      text = `${a.on}[${r}][${c}]`;
      val = fmt(row.v[c], s.heap);
    }
    const id = `${text}|${a.w}`;
    if (seen.has(id)) continue;
    seen.add(id);
    list.push({ on: a.on, ref: isRef(v) ? v.r : `s:${a.on}`, at, text, val, w: !!a.w });
  }
  return list.length ? { test: !!s.cond, list } : null;
}

// Draws the call tree, growing as the run goes: a call appears when it's made, the calls on the stack are the path down to the current one,
// and a finished call shows what it returned. Places come from the whole run, so nothing moves while it plays. Click a call to go there.
const CT_ROW = 64,
  CT_GAP = 12;
class CallTreeView {
  el: HTMLElement;
  onPick: (step: number) => void;
  items: any[];
  constructor(onPick: (step: number) => void) {
    this.el = el("div", "vz-ctree");
    this.onPick = onPick;
    this.items = [];
  }
  build(root) {
    const top = root.children.length === 1 ? root.children[0] : root; // one first call is the root; several (a class's calls) hang under "run"
    // each subtree gets the room of its widest level: leaves side by side, a parent centred over its children
    let depth = 0;
    const size = (n, d) => {
      n.d = d;
      depth = Math.max(depth, d);
      n.w = Math.min(200, Math.max(46, Math.max(n.label.length, n.value ? Math.min(n.value.length, 24) + 2 : 0) * 7 + 18));
      const kids = n.children.reduce((a, c) => a + size(c, d + 1) + CT_GAP, -CT_GAP);
      return (n.span = Math.max(n.w, kids));
    };
    const placed = [];
    const place = (n, left, parent) => {
      n.x = left + n.span / 2;
      placed.push([n, parent]);
      const kids = n.children.reduce((a, c) => a + c.span + CT_GAP, -CT_GAP);
      let x = left + (n.span - Math.max(0, kids)) / 2;
      for (const c of n.children) {
        place(c, x, n);
        x += c.span + CT_GAP;
      }
    };
    size(top, 0);
    place(top, 8, null);
    const W = top.span + 16,
      H = depth * CT_ROW + 52;
    const svg = svgEl("svg");
    svg.classList.add("vz-links");
    svg.setAttribute("width", String(W));
    svg.setAttribute("height", String(H));
    this.el.replaceChildren(svg);
    this.el.style.width = `${W}px`;
    this.el.style.height = `${H}px`;
    this.items = placed.map(([n, parent]) => {
      const b = el("button", "vz-cnode");
      const cr = el("span", "vz-cr");
      b.append(el("span", "vz-cl", n.label), cr);
      b.style.cssText = `left:${n.x - n.w / 2}px;top:${n.d * CT_ROW + 6}px;width:${n.w}px`;
      b.title = n.value === null ? n.full : `${n.full} → ${n.value}`;
      if (n.rep > 1) {
        // the same arguments as an earlier call: work done again (a memo / cache would skip it)
        b.classList.add("rep");
        b.append(el("span", "vz-rep", `×${n.rep}`));
        b.title += `\nCall ${n.rep} of ${n.twins.length} with these same arguments`;
      }
      if (n.id) b.onclick = () => this.onPick(n.call);
      this.el.append(b);
      let path = null;
      if (parent) {
        const y1 = parent.d * CT_ROW + 44,
          y2 = n.d * CT_ROW + 6;
        path = svgEl("path");
        path.setAttribute("class", "vz-link");
        path.setAttribute("d", `M${parent.x},${y1} C${parent.x},${(y1 + y2) / 2} ${n.x},${(y1 + y2) / 2} ${n.x},${y2}`);
        svg.append(path);
      }
      return { n, b, path, cr };
    });
  }
  /** The button of call `id`. */
  nodeOf(id) {
    return this.items.find((x) => x.n.id === id)?.b || null;
  }
  // `pending`: call id -> a waiting caller's line, the values its calls returned so far put in (1 + ?); `failed`: the current call raised
  update(i, step, pending = new Map(), failed = false) {
    const live = new Set(step.stack.map((f) => f.id)),
      cur = step.stack.length ? step.stack[step.stack.length - 1].id : -1;
    const twins = new Set(this.items.find((x) => x.n.id === cur && x.n.rep)?.n.twins || []);
    let curEl = null;
    for (const { n, b, path, cr } of this.items) {
      const shown = !n.id || n.call <= i;
      const done = n.ret >= 0 && n.ret <= i;
      const raised = !!n.id && !done && !live.has(n.id) && n.last < i;
      b.classList.toggle("off", !shown);
      b.classList.toggle("live", live.has(n.id));
      b.classList.toggle("cur", n.id === cur);
      b.classList.toggle("done", done);
      b.classList.toggle("bad", raised || (failed && n.id === cur));
      b.classList.toggle("twin", shown && twins.has(n) && n.id !== cur);
      const wait = !done && live.has(n.id) ? pending.get(n.id) : null;
      b.classList.toggle("wait", !!wait);
      cr.textContent = done ? `→ ${clip(n.value, 24)}` : raised ? "raised" : wait ? clip(wait, 24) : "";
      cr.title = wait || "";
      path?.classList.toggle("off", !shown);
      path?.classList.toggle("live", live.has(n.id));
      if (n.id === cur) curEl = b;
    }
    if (curEl) this.keepInView(curEl);
  }
  /** Scrolls the tree's pane (the box that scrolls, not the tree's own wrapper) the least that shows all of the current call with room
   * around it (some of the row under it: its calls come next), so the way down from the first call stays in view as long as it can and
   * the tree moves as little as it can from one step to the next. */
  keepInView(node: HTMLElement) {
    const pane = (this.el.closest(".vz-pane") as HTMLElement | null) || this.el.parentElement;
    if (!pane?.clientHeight) return; // (hidden)
    const p = pane.getBoundingClientRect(),
      r = node.getBoundingClientRect();
    const by = (lo: number, hi: number, from: number, to: number, room: number) => {
      room = Math.min(room, Math.max(0, (to - from - (hi - lo)) / 2));
      return lo < from + room ? lo - (from + room) : hi > to - room ? hi - (to - room) : 0;
    };
    const left = by(r.left, r.right, p.left, p.right, 24),
      top = by(r.top, r.bottom, p.top, p.bottom, 40);
    if (left || top) pane.scrollBy({ left, top });
  }
}

// The code as a tree of statements (from Python's own parser): what is inside what. The statements around the line about to run are
// marked, and each shows how many times its line has run so far. Click one to go to the next time it runs.
class CodeTreeView {
  el: HTMLElement;
  onPick: (line: number) => void;
  items: any[];
  constructor(onPick: (line: number) => void) {
    this.el = el("div", "vz-otree");
    this.onPick = onPick;
    this.items = [];
  }
  build(outline, code) {
    this.items = [];
    const list = (nodes) => {
      const ul = el("ul");
      for (const n of nodes) {
        const b = el("button", "vz-onode");
        b.append(
          el("span", `vz-ok k-${n.t.replace(/ /g, "-")}`, n.t),
          el("span", "vz-os", (code[n.l - 1] || "").trim()),
          el("span", "vz-oc"),
        );
        b.title = `Line ${n.l}: go to the next time it runs`;
        b.onclick = () => this.onPick(n.l);
        const li = el("li");
        li.append(b);
        if (n.c.length) li.append(list(n.c));
        ul.append(li);
        this.items.push({ n, b });
      }
      return ul;
    };
    this.el.replaceChildren(outline.length ? list(outline) : el("span", "vz-empty", "No statements"));
  }
  update(line, counts) {
    let cur = null;
    for (const it of this.items) {
      const on = line >= it.n.l && line <= it.n.e;
      it.b.classList.toggle("on", on);
      if (on && (!cur || it.n.l >= cur.n.l)) cur = it; // the innermost statement (a child comes after its parent)
      const k = counts.get(it.n.l) || 0;
      it.b.lastChild.textContent = k ? `×${k}` : "";
    }
    for (const it of this.items) it.b.classList.toggle("cur", it === cur);
    if (cur) keepRowInView(cur.b);
  }
}
/** Scrolls the code tree's box (only it: not the column or the page) the least that shows `row`. Nothing while the box is hidden. */
export function keepRowInView(row: HTMLElement) {
  const box = row.closest(".vz-otree")?.parentElement;
  if (!box) return;
  const r = row.getBoundingClientRect(),
    b = box.getBoundingClientRect();
  if (r.top < b.top) box.scrollTop -= b.top - r.top;
  else if (r.bottom > b.bottom) box.scrollTop += r.bottom - b.bottom;
}

// ---------------------------------------------------------------- the player
// Code selected on a page is often indented (a method out of its class) and may hold non-breaking spaces: Python takes neither.
export function clean(code) {
  const lines = code
    .replace(/\u00a0/g, " ")
    .replace(/\r\n?/g, "\n")
    .replace(/^\s*\n|\s+$/g, "")
    .split("\n");
  const pad = Math.min(...lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)[0].length));
  return lines.map((l) => l.slice(pad)).join("\n");
}

/** Python, JavaScript or C++, from how the code looks (code selected on a page doesn't say which). Ties go to Python. */
export function detectLanguage(code) {
  const count = (tests) => tests.filter((re) => re.test(code)).length;
  const py = count([
    /^\s*(async\s+)?def \w+\s*\(.*\)\s*(->[^:]*)?:\s*(#.*)?$/m,
    /^\s*(if|elif|else|for|while|try|except|finally|with|class)\b[^{;]*:\s*(#.*)?$/m,
    /\b(None|True|False|elif|self|lambda|nonlocal)\b/,
    /^\s*#/m,
    /^\s*from\s+[\w.]+\s+import\b/m,
    /\b(and|or|not) /,
  ]);
  const js = count([
    /\b(function|const|let|var|undefined|null)\b/,
    /=>/,
    /[;{}]\s*$/m,
    /===|!==|&&|\|\|/,
    /^\s*\/\//m,
    /\bthis\./,
    /\bconsole\.\w+\(/,
  ]);
  // C++ has the braces and semicolons JavaScript has, so what counts is what only C++ writes: each of these is worth two
  const cpp =
    2 *
    count([
      /^\s*#\s*include\s*[<"]/m,
      /\busing\s+namespace\b|\bstd::|\bnullptr\b|\b(cout|cin|endl)\b/,
      /\b(vector|unordered_map|unordered_set|map|set|multiset|stack|queue|priority_queue|deque|pair|list|array)\s*<[\w:<>,\s*]+>/,
      /\b(int|long|double|float|bool|char|void|auto|string|size_t)\s*[*&]*\s+\**\w+\s*\([^)]*\)\s*(const\s*)?(\{|$)/m,
      /\b(public|private|protected)\s*:/,
      /\w->\w+\s*[;=,)(.[]/,
    ]);
  if (cpp > js && cpp > py) return "cpp"; // (a tie is not enough)
  return js > py ? "javascript" : "python";
}

/** How one pasted test case came out, for its tab (and the summary of failures): `mark` is ✓ right, ✗ wrong answer,
 * ⚠ an error, ⋯ cut off, or "" when there's no expected answer to check; `cls` colours the tab (ok / bad / err);
 * `detail` is the tooltip. `rn` is the built run ({ expected, design, call }), `r` is its trace ({ error, truncated,
 * result }). The verdict matches the one shown for the open case (see compare()).
 * @returns {{ mark: string, cls: string, detail: string }} */
export function caseStatus(rn, r) {
  if (r.error) return { mark: "⚠", cls: "err", detail: r.error };
  if (r.truncated) return { mark: "⋯", cls: "", detail: "Stopped after 1,500 steps." };
  if (!rn.expected || rn.design) return { mark: "", cls: "", detail: rn.call };
  const got = r.result ? toJSON(r.result.v, r.result.heap) : undefined;
  const how = got === undefined ? null : compare(got, rn.expected);
  if (how === "same") return { mark: "✓", cls: "ok", detail: `expected ${rn.expected}` };
  if (how === "order") return { mark: "✓", cls: "ok", detail: `same items, another order · expected ${rn.expected}` };
  return { mark: "✗", cls: "bad", detail: `got ${JSON.stringify(got)}, expected ${rn.expected}` };
}

// the result; a linked list or tree as LeetCode writes it (ListNode [5,4,3,2,1]), not just its first node
export function resultText({ v, heap }) {
  const o = objOf(v, heap);
  const j = o && isNode(o) ? toJSON(v, heap) : undefined;
  return j === undefined ? fmt(v, heap) : `${o.cls} ${JSON.stringify(j)}`;
}

/** A piece of a sentence (see story.js): plain text, code, a value (accent) or an error (red). */
export type Part = string | { code: string } | { val: string } | { err: string };
/** What the player shows now, for the page around it (React renders it): the caption, where the run is, the code line, the output. */
export interface PlayerView {
  frames: number;
  at: number;
  playing: boolean;
  speed: number;
  recursive: boolean;
  line: number | null;
  err: boolean;
  cause: { line: number; name: string; value: string } | null;
  where: string;
  sentence: Part[];
  details: Part[][];
  printed: string | null;
  last: boolean;
  callSum: string;
  hint: string | null;
  /** bumps when the boxes' kept room is let go (a new run, another width): the page lets its own boxes' room go too */
  epoch: number;
}
export const EMPTY_VIEW: PlayerView = {
  frames: 0,
  at: 0,
  playing: false,
  speed: 1,
  recursive: false,
  line: null,
  err: false,
  cause: null,
  where: "",
  sentence: [],
  details: [],
  printed: null,
  last: false,
  callSum: "",
  hint: null,
  epoch: 0,
};
/** The boxes the player draws in. The page owns them (React renders them, empty); the player fills them and shows / hides the panes. */
export interface PlayerEls {
  /** the app's root (.vz): the animations' speed (--vz-dur) is set on it */
  root: HTMLElement;
  /** the column the pictures are in; data-split is set on it while the call tree shows over the data, and data-empty while there's no run
   * to show (the page puts what's going on in the caption's place) */
  right: HTMLElement;
  /** the top of the column that stays put over the pictures (the caption, the picture switch, the variables): scrolling a picture into
   * view leaves room for it */
  caption?: HTMLElement | null;
  stage: HTMLElement;
  varBar: HTMLElement;
  /** the call tree's pane, and the box in it the tree goes in */
  treePane: HTMLElement;
  calls: HTMLElement;
  /** the code tree's box (the page shows it in place of the code, when asked) */
  outline: HTMLElement;
}
export interface PlayerHooks {
  /** a caller's line badge is hovered: light that line of the code (null: hover ended) */
  onLineHover?: (line: number | null) => void;
}
export type Player = ReturnType<typeof createPlayer>;

/** The visualizer without the page around it: replays a trace in the boxes it's given (the data, the variables, the call tree, the code
 * tree) and tells the page what to show around them (the caption, the line, the output) through subscribe / getSnapshot. */
export function createPlayer(els: PlayerEls, hooks: PlayerHooks = {}) {
  const { root: host, right, stage, varBar, treePane } = els;
  const caption = els.caption || null;
  let code = []; // the lines of the code that was traced
  let result = null; // the trace
  let story: { frames: any[]; chapters: any[]; entry: any; effects?: any[] } = { frames: [], chapters: [], entry: null }; // the run told line by line (see story.js): its frames are the stops
  let fk = 0; // the frame shown
  let recursive = false; // the run calls a function inside itself: its calls are drawn as a tree over the data, which is the current call's
  let i = 0, // its step
    playing = false,
    speed = 1,
    timer = null;
  let hint: string | null = null,
    callSum = "",
    epoch = 0;
  // the page subscribes to what's shown (useSyncExternalStore): one snapshot per change, the same object until the next
  let view: PlayerView = EMPTY_VIEW;
  const listeners = new Set<() => void>();
  const emit = () => {
    view = snapshot();
    listeners.forEach((l) => l());
  };
  // the pictures: the data (the current call's structures; above them, when the code recurses, the tree of its calls, the way down to the
  // current one lit), and the code's statement tree
  const calls = new CallTreeView((n) => go(n));
  const codeTree = new CodeTreeView((line) => jumpToLine(line));
  els.calls.replaceChildren(calls.el);
  els.outline.replaceChildren(codeTree.el);
  // hovering (or focusing) a variable lights everywhere it's drawn in its call: its chip, pointers, the cells they point at
  const linkScope = (t) => {
    const fr = t.closest(".vz-frame");
    if (fr && !fr.classList.contains("top")) return [fr];
    return [stage.querySelector(".vz-frame.top"), varBar].filter(Boolean);
  };
  const linkOn = (e) => {
    const t = e.target.closest?.("[data-var]");
    if (!t || !(stage.contains(t) || varBar.contains(t))) return;
    const vars = t.dataset.var.split(" ");
    for (const root of linkScope(t))
      root
        .querySelectorAll("[data-var]")
        .forEach((el) => el.dataset.var.split(" ").some((v) => vars.includes(v)) && el.classList.add("link"));
  };
  const linkOff = (e) => e.target.closest?.("[data-var]") && right.querySelectorAll(".link").forEach((el) => el.classList.remove("link"));
  // the room boxes have kept (holdRoom) was for another width
  let room = new WeakMap(),
    rightWidth = 0;
  const resized = new ResizeObserver(() => {
    if (right.clientWidth === rightWidth) return;
    rightWidth = right.clientWidth;
    freeRoom();
    if (story.frames.length) holdRoom(); // (which pictures need a whole row, at this width)
    emit();
  });
  resized.observe(right);
  // one step's animation time, for the speed (--vz-dur on the host); 0 while the steps come faster than it (a key held down, the
  // timeline dragged), so the pictures keep up instead of trailing behind
  const durFor = (v: number) => `${Math.round(320 / v)}ms`;
  let lastMove = 0,
    rapid = false,
    calm = null;
  right.addEventListener("mouseover", linkOn);
  right.addEventListener("focusin", linkOn);
  right.addEventListener("mouseout", linkOff);
  right.addEventListener("focusout", linkOff);
  host.style.setProperty("--vz-dur", durFor(1));
  const steps = () => (result ? result.steps : []);
  const currentStep = () => steps()[i];
  // A bigger move, over the frames: step over (the next line of this call or its caller: the calls the line makes are skipped), back
  // over, step out (this call's return), the next pass of the loop around the line that ran.
  function jump(kind) {
    const fs = story.frames,
      cur = fs[fk];
    if (!cur) return;
    const all = steps();
    const depth = (f) => all[f.i].stack.length,
      id = (f) => frameAt(all, f.i);
    const d = depth(cur),
      me = id(cur);
    const loop = kind === "pass" && cur.line ? loopAround(result.outline, cur.line) : null;
    const out = (f) => depth(f) < d || (id(f) === me && (f.line < loop.l || f.line > loop.e));
    const to = {
      over: (f) => depth(f) <= d,
      back: (f) => depth(f) <= d,
      out: (f) => (f.kind === "return" && id(f) === me) || depth(f) < d,
      pass: (f) => (id(f) === me && f.line === headerOf(loop) && (f.loopPass !== undefined || f.loopEnds)) || out(f),
    }[kind === "pass" && !loop ? "over" : kind];
    const k = kind === "back" ? fs.findLastIndex((f, n) => n < fk && to(f)) : fs.findIndex((f, n) => n > fk && to(f));
    goFrame(k >= 0 ? k : kind === "back" ? 0 : fs.length - 1);
  }
  // The keys that move through the run. The page decides which key presses are for it (not typing, not a menu): true when it was one.
  function key(e: KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    if (e.key === "ArrowRight" && e.shiftKey) jump("over");
    else if (e.key === "ArrowLeft" && e.shiftKey) jump("back");
    else if (e.key === "ArrowUp" && e.shiftKey) jump("out");
    else if (e.key === "ArrowDown" && e.shiftKey) jump("pass");
    else if (e.key === "ArrowRight") goFrame(fk + 1);
    else if (e.key === "ArrowLeft") goFrame(fk - 1);
    else if (e.key === "Home") goFrame(0);
    else if (e.key === "End") goFrame(story.frames.length - 1);
    else if (e.key === " ") toggle();
    else return false;
    e.preventDefault();
    return true;
  }
  // the call tree shows over the data while the code recurses; with no run, the column shows the page's word on why (data-empty). Both
  // are set before drawing, so the boxes have their size when the pictures are measured.
  function layout() {
    treePane.hidden = !recursive;
    right.dataset.split = String(recursive);
    right.toggleAttribute("data-empty", !story.frames.length);
    if (story.frames.length) draw(false);
    else emit();
  }
  // The run shown is of other code once the code is edited: it goes, until the next Run. `why` is said where the caption was.
  function clear(why: string | null = null) {
    stop();
    result = null;
    effects = [];
    story = { frames: [], chapters: [], entry: null };
    fk = 0;
    frameEls.clear();
    for (const box of [stage, varBar, calls.el, codeTree.el]) box.replaceChildren();
    freeRoom();
    callSum = "";
    hint = why;
    right.toggleAttribute("data-empty", true);
    emit();
  }
  function jumpToLine(line) {
    const fs = story.frames;
    const at = (f) => f.line === line && f.kind !== "call";
    let k = fs.findIndex((f, n) => n > fk && at(f));
    if (k < 0) k = fs.findIndex(at); // (wraps around to the first time)
    if (k >= 0) goFrame(k);
  }
  function stop() {
    const was = playing;
    playing = false;
    clearTimeout(timer);
    if (was) emit();
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (fk >= story.frames.length - 1) return stop();
      goFrame(fk + 1, false);
      schedule();
    }, STEP_MS / speed);
  }
  function toggle() {
    if (!story.frames.length) return;
    if (playing) return stop();
    if (fk >= story.frames.length - 1) goFrame(0);
    playing = true;
    emit();
    schedule();
  }
  function setSpeed(v: number) {
    speed = v;
    if (!rapid) host.style.setProperty("--vz-dur", durFor(speed));
    if (playing) schedule();
    emit();
  }
  // views live as long as their frame and variable, so a change animates instead of redrawing
  const frameEls = new Map(); // frame id -> { el, vars, views: Map(name -> { kind, view, wrap }) }
  const framePref = new Map(); // frame id -> open or not, once its header was clicked
  let lastTop = null; // the current call when last drawn
  let callOf = new Map(); // frame id -> its call in the call tree
  let sorts = new Set(); // lists whose items a test compares with each other (sorting code)
  let effects = []; // step -> what the line that ran before it read and wrote (lineEffects)
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  // to frame k (one forward or back animates)
  function goFrame(k, fromUser = true) {
    const fs = story.frames;
    if (!fs.length) return;
    k = Math.max(0, Math.min(fs.length - 1, k));
    // steps faster than an animation (a key held down, the timeline dragged): drawn without animating until they slow down
    const now = performance.now();
    if (fromUser && now - lastMove < 140) {
      if (!rapid) host.style.setProperty("--vz-dur", "0ms");
      rapid = true;
      clearTimeout(calm);
      calm = setTimeout(() => {
        rapid = false;
        host.style.setProperty("--vz-dur", durFor(speed));
      }, 220);
    }
    lastMove = now;
    const animate = !rapid && (Math.abs(k - fk) === 1 || k === fk);
    const forward = k === fk + 1;
    if (fromUser && playing && !forward) stop();
    fk = k;
    i = fs[k].i;
    draw(animate);
    if (forward && animate && !reduced.matches) fly();
  }
  // to step n (a call in the call tree): its frame, else the next one after it (or before it, going back)
  function go(n) {
    const fs = story.frames;
    let k = fs.findIndex((f) => f.i === n);
    if (k < 0) k = n > i ? fs.findIndex((f) => f.i > n) : fs.findLastIndex((f) => f.i < n);
    goFrame(k >= 0 ? k : n > i ? fs.length - 1 : 0);
  }

  function draw(animate) {
    const all = steps(),
      fs = story.frames,
      f = fs[fk],
      s = all[i],
      prev = fk > 0 ? all[fs[fk - 1].i] : undefined;
    const err = f.kind === "error";
    drawStack(s, prev, animate);
    if (recursive) calls.update(i, s, pendingAll(s), err);
    const counts = new Map();
    for (const g of fs.slice(0, fk + 1)) if (g.line && g.kind !== "call") counts.set(g.line, (counts.get(g.line) || 0) + 1);
    codeTree.update(f.line || s.line, counts);
    holdRoom();
    keepInView();
    emit();
  }
  // What the page shows around the pictures, for the frame shown.
  function snapshot(): PlayerView {
    const fs = story.frames,
      f = fs[fk],
      all = steps(),
      s = all[i];
    const base = { ...EMPTY_VIEW, playing, speed, recursive, callSum, hint, epoch };
    if (!result || !f || !s) return base;
    const out = [...all.slice(0, i + 1)].reverse().find((x) => x.out)?.out;
    return {
      ...base,
      frames: fs.length,
      at: fk,
      line: f.line || null,
      err: f.kind === "error",
      cause: f.kind === "error" ? f.cause || null : null,
      ...captionFor(f, s),
      printed: out || null,
      last: fk === fs.length - 1,
    };
  }
  // Boxes only grow while stepping, so nothing moves under the reader's eye from one step to the next: the variables and each picture
  // keep the most room they've needed (until the next run, or a change of the column's width). (The page does the same for the caption.)
  function holdRoom() {
    // A picture wider than its half of the row (a wide column puts small pictures two to a row) takes the whole row instead of scrolling
    // in half of it, and keeps it for the run, so it doesn't move from one step to the next. (All of them read, then the classes set.)
    const narrow = [...stage.querySelectorAll(".vz-struct:not(.vz-big, .vz-wide)")].filter((w) => {
      const box = w.querySelector(".vz-scroll");
      return box && box.scrollWidth > box.clientWidth + 1;
    });
    narrow.forEach((w) => w.classList.add("vz-wide"));
    // (every height read first, then the boxes that grew written: reading after each write would lay the page out once per picture)
    const boxes = [varBar, ...stage.querySelectorAll(".vz-struct")] as HTMLElement[];
    const needs = boxes.map((el) => el.offsetHeight);
    boxes.forEach((el, k) => {
      if (needs[k] <= (room.get(el) || 0)) return;
      room.set(el, needs[k]);
      el.style.minHeight = `${needs[k]}px`;
    });
  }
  function freeRoom() {
    room = new WeakMap();
    epoch++;
    for (const el of [varBar, ...stage.querySelectorAll(".vz-struct")] as HTMLElement[]) el.style.minHeight = "";
    stage.querySelectorAll(".vz-wide").forEach((w) => w.classList.remove("vz-wide"));
  }
  // What the line touched stays in view without scrolling by hand: each of the current call's pictures scrolls its own box to the cells
  // the line touched (or else where its variables point), and the pictures' box to the picture the line touched.
  function keepInView() {
    // the variables row, when it has more than it shows: the ones the line changed or compared
    if (varBar.scrollHeight > varBar.clientHeight + 1) {
      const hot = [...varBar.querySelectorAll(".vz-var:is(.wr, .cmp)")];
      if (hot.length) bring(varBar, hot);
    }
    const top = stage.querySelector(".vz-frame.top");
    if (!top) return;
    let first = null;
    for (const w of top.querySelectorAll(".vz-struct")) {
      const box = w.querySelector(".vz-scroll");
      if (!box) continue;
      const marked = [...box.querySelectorAll(":is(.cmp, .swp, .rd, .wr):not(.vz-ptr)")];
      const hits = marked.length ? marked : [...box.querySelectorAll("[data-var]")];
      if (hits.length) bring(box, hits);
      if (!first && (marked.length || w.classList.contains("active"))) first = { w, hit: hits[0] };
    }
    // (only when what it touched is out of view: two pictures in turn don't rock the box; then the picture, or the cell when the picture
    // is taller than the box)
    if (first && !inView(first.hit || first.w, !!first.hit))
      reveal(first.hit && first.w.offsetHeight > stage.clientHeight ? first.hit : first.w);
  }
  /** Whether `e` shows in the pictures' box: all of it (`whole`), or some. */
  function inView(e, whole) {
    const r = e.getBoundingClientRect(),
      b = stage.getBoundingClientRect();
    return whole ? r.top >= b.top - 1 && r.bottom <= b.bottom + 1 : r.bottom > b.top + 8 && r.top < b.bottom - 8;
  }
  // Scrolls `box` the least that shows `els` (or the first of them, when they don't all fit), across and down.
  function bring(box, els) {
    const b = box.getBoundingClientRect();
    const rs = els.map((e) => e.getBoundingClientRect());
    const pad = 6;
    /** how far to scroll along one axis: [lo, hi] are the items' edges, [pos, pos + size] the box's */
    const by = (lo, hi, pos, size) => {
      let a = Math.min(...lo),
        z = Math.max(...hi);
      if (z - a > size - 2 * pad) [a, z] = [lo[0], hi[0]];
      if (a < pos + pad) return a - (pos + pad);
      if (z > pos + size - pad) return Math.min(z - (pos + size - pad), a - (pos + pad));
      return 0;
    };
    box.scrollLeft += by(
      rs.map((r) => r.left),
      rs.map((r) => r.right),
      b.left + box.clientLeft,
      box.clientWidth,
    );
    box.scrollTop += by(
      rs.map((r) => r.top),
      rs.map((r) => r.bottom),
      b.top + box.clientTop,
      box.clientHeight,
    );
  }

  // A value the line that ran copied flies from where it was read to where it went (a cell, a variable); a call's result flies up the
  // tree to its caller.
  function fly() {
    const f = story.frames[fk],
      s = currentStep();
    const send = (from, to, text) => {
      const a = from?.getBoundingClientRect(),
        b = to?.getBoundingClientRect();
      if (!a?.width || !b?.width || !text) return;
      const e = h("span.vz-fly", { textContent: text });
      e.style.left = `${a.left + a.width / 2}px`;
      e.style.top = `${a.top + a.height / 2}px`;
      document.body.append(e);
      const dx = b.left + b.width / 2 - (a.left + a.width / 2),
        dy = b.top + b.height / 2 - (a.top + a.height / 2);
      const run = e.animate(
        [{ transform: "translate(-50%, -50%)" }, { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`, opacity: 0.6 }],
        { duration: 560 / speed, easing: "cubic-bezier(0.3, 0.7, 0.3, 1)" },
      );
      run.onfinish = run.oncancel = () => e.remove();
    };
    if (f.kind === "return" && recursive && s.stack.length > 1) {
      send(calls.nodeOf(s.stack.at(-1).id), calls.nodeOf(s.stack.at(-2).id), clip(fmt(s.ret, s.heap), 12));
      return;
    }
    const e = effects[i];
    const fe = frameEls.get(frameAt(steps(), i));
    if (!e || e.test || !fe) return;
    const reads = e.list.filter((x) => !x.w && x.at !== null && x.val !== null);
    if (!reads.length) return;
    const cellOf = (ref, at) => {
      const item = [...fe.views.values()].find((x) => x.ref === ref && x.view);
      if (item?.kind === "grid") {
        const [r, c] = String(at).split(",").map(Number);
        return item.view.cells?.[r]?.[c] || null;
      }
      return item?.kind === "array" ? item.view.cells.children[at] || null : null;
    };
    const cellText = (c) => (c.classList.contains("vz-cell") ? c.firstChild.textContent : c.textContent);
    const targets = [
      ...e.list.filter((x) => x.w && x.at !== null).map((x) => ({ to: cellOf(x.ref, x.at), w: x })),
      ...[...fe.chips.values()].filter((c) => c.classList.contains("wr")).map((c) => ({ to: c, w: null })),
    ];
    for (const { to, w } of targets) {
      if (!to || to.classList.contains("swp")) continue; // (a swap shows as the two moving)
      const text = w ? cellText(to) : to.lastChild.textContent;
      const src = reads.find((r) => r.val === text && !(w && r.ref === w.ref && r.at === w.at));
      if (src) send(cellOf(src.ref, src.at), to, text);
    }
  }

  // the caption: where the run is (the loop's pass, or the calls down to this one), what the line did, and for an error, why
  function captionFor(f, s) {
    const details = [f.detail, f.detail2, recursive && waitNote(f, s), ...(f.kind === "call" ? repeatNote(i).map((t) => [t]) : [])];
    return { where: whereOf(f, s), sentence: f.sentence || [], details: details.filter(Boolean) };
  }
  const callLabel = (g) => callOf.get(g.id)?.label || `${fnName(g.fn)}()`;
  function whereOf(f, s): string {
    const calls = s.stack.filter((g) => g.fn !== "<module>");
    // recursion: the calls down to this one (the tree's lit path)
    if (recursive && calls.length) {
      const path = calls.length > 4 ? [calls[0], null, ...calls.slice(-2)] : calls;
      return path.map((g) => (g ? callLabel(g) : "…")).join(" › ");
    }
    const c = story.chapters.find((x) => fk >= x.at && fk < x.end);
    if (!c) return "";
    const kind = c.label.replace(/ \d+$/, "");
    const of = /\d$/.test(c.label) ? ` of ${story.chapters.filter((x) => x.label.startsWith(`${kind} `)).length}` : "";
    const top = s.stack[s.stack.length - 1];
    const inside = top && story.entry && top.id !== story.entry.id && top.fn !== "<module>" ? ` · inside ${callLabel(top)}` : "";
    return `${c.label}${of}${c.hint ? ` · ${c.hint}` : ""}${inside}`;
  }
  // A caller waiting on the calls its line makes, its line with the values they returned so far put in, and "?" for the one running
  // (return fib(n - 1) + fib(n - 2) → return 1 + ?). null when that can't be told from the line.
  function pendingOf(g) {
    const all = steps();
    let k = i;
    while (k >= 0 && !(all[k].ev === "line" && frameAt(all, k) === g.id)) k--;
    const node = callOf.get(g.id);
    if (!node || k < 0) return null;
    const live = new Set(all[i].stack.map((x) => x.id));
    const kids = node.children.filter((c) => c.call > k && c.call <= i);
    const vals = kids.map((c) => (c.ret >= 0 && c.ret <= i ? c.value : live.has(c.id) ? "?" : null));
    return vals.length && !vals.includes(null) ? fillCalls((code[g.line - 1] || "").trim(), kids, vals) : null;
  }
  // every waiting caller's line (call id -> text), for the tree
  function pendingAll(s) {
    const out = new Map();
    for (const g of s.stack.slice(0, -1)) {
      const p = pendingOf(g);
      if (p) out.set(g.id, p.replace(/^return\s+/, "").replace(/;$/, ""));
    }
    return out;
  }
  // a call or a return: what the caller's line is now
  function waitNote(f, s) {
    const g = s.stack[s.stack.length - 2];
    if (!g || g.fn === "<module>" || (f.kind !== "call" && f.kind !== "return")) return null;
    const p = pendingOf(g);
    if (!p) return null;
    const who = { code: callLabel(g) };
    return f.kind === "call" ? [who, " waits for it: ", { code: p }] : [who, " gets ", { val: fmt(s.ret, s.heap) }, ": ", { code: p }];
  }
  // a call made before with the same arguments (recursion without a memo): what it returned then
  function repeatNote(n) {
    const node = callOf.get(frameAt(steps(), n));
    if (!node || !(node.rep > 1)) return [];
    const first = node.twins[0];
    return first.ret >= 0 && first.ret < n
      ? [`Called before with these arguments: it returned ${first.value} then (a memo / cache could reuse that)`]
      : ["Called before with these arguments, and that call hasn't returned yet"];
  }

  // The test on the line that just ran in step n's call (an if / elif / while, or a JavaScript for): the step that was about to run it
  // (k), what it came out as (cond) and the test (c, from the tracer's table). null when that line tested nothing.
  function testBefore(n) {
    const all = steps(),
      id = frameAt(all, n);
    for (let k = n - 1; k >= 0; k--)
      if (frameAt(all, k) === id) {
        const c = all[k].ev === "line" && all[k].cond;
        return c && typeof c.v === "boolean" && result.conds?.[c.k] ? { k, cond: c, c: result.conds[c.k] } : null;
      }
    return null;
  }
  // The lookups the line about to run will do, worked out from the current values: "is 9 - 7 = 2 in seen? yes".
  function lookups(s, frame) {
    const info = (result.pointers || {})[frame.fn];
    if (!info || !info.probes) return [];
    const vars = variables(frame, s.heap);
    const ints = new Map(vars.filter(([, v]) => Number.isInteger(v)).map(([k, v]) => [k, v]));
    const byName = new Map(vars);
    const out = [];
    for (const p of info.probes) {
      if (p.line !== s.line || !byName.has(p.on)) continue;
      const val = evaluate(p.e, ints, frame, s.heap);
      if (val === null) continue;
      const o = objOf(byName.get(p.on), s.heap);
      const key = keyOf(val, o, s.heap);
      const shown = p.text.replace(/\s+/g, " ");
      const math = shown === key ? key : `${shown} = ${key}`;
      if (p.kind === "in" && o) {
        const keys = o.t === "dict" ? o.kv.map(([k]) => keyOf(k, o, s.heap)) : (o.v || []).map((x) => fmt(x, s.heap));
        const found = keys.includes(key);
        out.push({ on: p.on, key, idx: val, miss: !found, text: `is ${math} in ${p.on}? ${found ? "yes" : "no"}` });
      } else out.push({ on: p.on, key, idx: val, label: shown, text: `reads ${p.on}[${math}]` });
    }
    return out.slice(0, 2);
  }

  function drawStack(s, prev, animate) {
    // recursion: the callers the call tree has lit (the same function, again deeper) aren't drawn; the others are (the outer function
    // with the grid a nested dfs fills)
    const drawn = s.stack.filter((f, d) => !recursive || !s.stack.slice(d + 1).some((g) => g.fn === f.fn));
    const live = new Set(drawn.map((f) => f.id));
    for (const [id, fe] of frameEls)
      if (!live.has(id)) {
        fe.el.remove();
        fe.scalars.remove();
        frameEls.delete(id);
      }
    const prevFrames = new Map((prev ? prev.stack : []).map((f) => [f.id, f]));
    const topFrame = s.stack[s.stack.length - 1];
    // the callers' structures the current call also has (a list sorted in place, a grid searched) are drawn once, in the current call
    const shared = new Set(variables(topFrame, s.heap).flatMap(([, v]) => (isRef(v) ? [v.r] : [])));
    drawn.forEach((f, slot) => {
      const depth = s.stack.indexOf(f);
      const isTop = depth === s.stack.length - 1;
      let fe = frameEls.get(f.id);
      if (!fe) {
        fe = {
          el: h("div.vz-frame"),
          head: h("div.vz-fhead"),
          scalars: h("div.vz-scalars"),
          structs: h("div.vz-structs"),
          views: new Map(),
          chips: new Map(),
        };
        const id = f.id;
        fe.head.onclick = () => {
          if (fe.isTop) return;
          framePref.set(id, !fe.open);
          draw(false);
        };
        fe.head.onkeydown = (e) => {
          if (fe.isTop || (e.key !== "Enter" && e.key !== " ")) return;
          e.preventDefault();
          e.stopPropagation(); // (space would also play the run)
          fe.head.click();
        };
        fe.el.append(fe.head, fe.scalars, fe.structs);
        if (animate) fe.el.classList.add("enter");
        frameEls.set(f.id, fe);
      }
      if (stage.children[slot] !== fe.el) stage.insertBefore(fe.el, stage.children[slot] || null);
      // the current call and its two callers are open; a click on a caller's header opens or closes it
      fe.isTop = isTop;
      fe.open = isTop || (framePref.has(f.id) ? framePref.get(f.id) : slot >= drawn.length - 3);
      fe.el.classList.toggle("top", isTop);
      fe.el.classList.toggle("ret", isTop && s.ev === "return");
      fe.el.classList.toggle("paused", !isTop && fe.open);
      fe.el.classList.toggle("collapsed", !fe.open);
      // a single call of code that doesn't recurse: no header (the caption says where the run is)
      fe.el.classList.toggle("solo", isTop && !recursive && drawn.length === 1);
      // the current call's variables go to the row under the caption; a caller's are on its card
      if (isTop) {
        if (fe.scalars.parentNode !== varBar) varBar.replaceChildren(fe.scalars);
      } else if (fe.scalars.parentNode !== fe.el) fe.el.insertBefore(fe.scalars, fe.structs);
      fe.head.title = isTop ? "" : `Click to ${fe.open ? "hide" : "show"} this call's data`;
      if (isTop) {
        fe.head.removeAttribute("role");
        fe.head.removeAttribute("tabindex");
        fe.head.removeAttribute("aria-expanded");
      } else {
        fe.head.setAttribute("role", "button");
        fe.head.tabIndex = 0;
        fe.head.ariaExpanded = String(fe.open);
      }
      frameHead(fe, f, s, slot, isTop);
      // nodes the outer frames point at (recursion on a tree): drawn too, so the top frame shows the whole tree and the path down it
      const outerNodes = s.stack.slice(0, depth).flatMap((o) => o.loc.filter(([, x]) => isNode(objOf(x, s.heap))).map(([, x]) => x.r));
      drawFrame(
        fe,
        f,
        s.heap,
        prevFrames.get(f.id),
        prev ? prev.heap : {},
        animate && prevFrames.has(f.id),
        isTop,
        outerNodes,
        isTop ? null : shared,
        s.stack,
      );
    });
    // a new current call comes into view
    const topEl = frameEls.get(topFrame.id)?.el;
    if (topEl && topFrame.id !== lastTop) reveal(topEl);
    lastTop = topFrame.id;
  }
  // Scrolls the pictures' own box (not the page: on a narrow screen the page scrolls, and the caption and code would go) to show `e`.
  function reveal(e) {
    const box = [stage, right].find((b) => getComputedStyle(b).overflowY !== "visible" && b.scrollHeight > b.clientHeight);
    if (!box) return;
    const r = e.getBoundingClientRect(),
      b = box.getBoundingClientRect(),
      top = b.top + (box === right ? caption?.offsetHeight || 0 : 0); // (the caption stays at the top of the column)
    if (r.bottom > b.bottom) box.scrollTop += Math.min(r.bottom - b.bottom, r.top - top);
    else if (r.top < top) box.scrollTop -= top - r.top;
  }

  // A frame's header: the call (with its arguments), line badge, and return status if returning.
  // Frames are indented by depth and connected with a continuous rail to show the call chain.
  function frameHead(fe, f, s, depth, isTop) {
    const label = (g) => (g.fn === "<module>" ? "global frame" : callOf.get(g.id)?.label || `${g.fn}()`);
    const maxIndent = 4; // cap indentation for deep recursion
    const indentSteps = Math.min(depth, maxIndent);
    const indentPx = indentSteps * 16;

    // indent the whole card, not just the header
    fe.el.style.setProperty("--indent", `${indentPx}px`);
    // add connector class for frames with a caller (all except the first)
    fe.el.classList.toggle("has-connector", depth > 0);

    const children = [];

    // caret for non-top frames
    if (!isTop) {
      children.push(h("span.vz-caret", { textContent: fe.open ? "▾" : "▸" }));
    }

    // call label
    const callLabel = h("b", { textContent: label(f) });
    if (!isTop) {
      // put the full paused-at code in tooltip
      const codeLine = (code[f.line - 1] || "").trim();
      callLabel.title = `paused at line ${f.line}: ${codeLine}`;
    }
    children.push(callLabel);

    // return status for returning frames
    if (isTop && s.ev === "return") {
      children.push(h("span.vz-fstat", { textContent: `→ returns ${fmt(s.ret, s.heap)}` }));
    }

    // line badge for non-top frames (shows where the caller is paused)
    if (!isTop) {
      const lineBadge = h("span.vz-line-badge", { textContent: `line ${f.line}` });
      lineBadge.onmouseenter = () => hooks.onLineHover?.(f.line);
      lineBadge.onmouseleave = () => hooks.onLineHover?.(null);
      children.push(lineBadge);
    }

    fe.head.replaceChildren(...children);
  }

  // What the test that just ran in the current call compared: list items (list name -> indexes), grid cells (name -> "r,c") and
  // variables. Only the operands the run worked out (an and / or can stop early).
  function compared(ints, frame, heap) {
    const t = testBefore(i);
    const out = { cells: new Map(), grid: new Map(), vars: new Set() };
    if (!t) return out;
    const add = (m, k, x) => m.set(k, (m.get(k) || new Set()).add(x));
    for (const [k] of t.cond.o) {
      const op = t.c.ops[k];
      if (!op || !op.on) continue;
      if (op.ix) {
        const x = evaluate(op.ix, ints, frame, heap);
        if (x !== null) add(out.cells, op.on, x);
      } else if (op.rc) {
        const r = evaluate(op.rc[0], ints, frame, heap),
          c = evaluate(op.rc[1], ints, frame, heap);
        if (r !== null && c !== null) add(out.grid, op.on, `${r},${c}`);
      } else out.vars.add(op.on);
    }
    return out;
  }

  // `shared`: for a caller, the structures the current call draws (here they're a chip)
  // The items (index) / cells ("r,c") of the container `ref` the line that ran read (rd) and wrote (wr). A cell read and written
  // (dp[i] = min(dp[i], ...)) counts as written; a test's reads are shown as what it compared.
  function touched(ref) {
    const e = effects[i],
      out: { rd?: Set<any>; wr?: Set<any> } = {};
    for (const x of e?.list || []) if (x.ref === ref && (x.w || !e.test) && x.at !== null) (out[x.w ? "wr" : "rd"] ||= new Set()).add(x.at);
    if (out.rd && out.wr) for (const k of out.wr) out.rd.delete(k);
    return out;
  }
  // The items / cells of `ref` written by any line so far: how far a DP table has been filled.
  function filledSoFar(ref) {
    const out = new Set();
    for (let k = 0; k <= i; k++) for (const x of effects[k]?.list || []) if (x.w && x.ref === ref && x.at !== null) out.add(x.at);
    return out;
  }
  // A table the code fills (a DP table; not a list it was given): the cells it writes later in the run but hasn't yet. null for anything
  // else.
  function unfilled(ref, name, frame, keys) {
    const call = callOf.get(frame.id);
    if (call && steps()[call.call].params?.includes(name)) return null;
    const later = new Set();
    for (let k = i + 1; k < effects.length; k++)
      for (const x of effects[k]?.list || []) if (x.w && x.ref === ref && x.at !== null) later.add(x.at);
    if (!later.size) return null;
    const done = filledSoFar(ref);
    const out = new Set(keys.filter((k) => later.has(k) && !done.has(k)));
    return out.size ? out : null;
  }
  // runs [from, to] of 2 or more items at the start or end of a list that are where they'll be once sorted
  function sortedRuns(nums) {
    const at = [...settled(nums)].sort((a: number, b: number) => a - b) as number[];
    const runs = [];
    for (const k of at) {
      const last = runs.at(-1);
      if (last && last[1] === k - 1) last[1] = k;
      else runs.push([k, k]);
    }
    return runs.filter(([a, b]) => b > a);
  }
  // `stack`: the frames on the call stack (a recursion over a grid marks the cells its callers are at)
  function drawFrame(fe, frame, heap, prevFrame, prevHeap, animate, isTop, outerNodes = [], shared = null, stack = []) {
    const vars = variables(frame, heap);
    const ptrInfo = (result.pointers || {})[frame.fn] || { idx: {}, keys: {}, grid: {} };
    // the lookups the line that ran did, with the values then (is 2 in seen? no)
    const from = steps()[story.frames[fk]?.from];
    const looks = isTop && from?.ev === "line" && frameAt([from], 0) === frame.id ? lookups(from, from.stack.at(-1)) : [];
    const ints = new Map(vars.filter(([, v]) => Number.isInteger(v)).map(([k, v]) => [k, v]));
    const valuesByName = new Map(vars.map(([k, v]) => [k, v]));
    const before = new Map(prevFrame ? variables(prevFrame, prevHeap) : []);
    const cmp = isTop ? compared(ints, frame, heap) : null;
    const asChip = new Set();
    const bad = isTop && story.frames[fk]?.kind === "error" ? story.frames[fk].bad : null;
    // track which variables are drawn as pointers/labels (for hover linking and static cue on chips)
    const drawnAsPointer = new Set();
    // which variable points at which node (for lists, trees, graphs)
    const nodeLabels = new Map();
    for (const [k, v] of vars) {
      const o = objOf(v, heap);
      if (o && isNode(o)) nodeLabels.set(v.r, [...(nodeLabels.get(v.r) || []), k]);
    }
    const shownRefs = new Set();
    const seenNames = new Set();
    let order = 0;
    // structures first (in variable order), scalars as chips
    for (const [name, v] of vars) {
      const len = typeof v === "string" ? v.length : (objOf(v, heap)?.v?.length ?? 0);
      // (one just past the end only when the code indexes the list with it, or it just moved there: a loop's end is no pointer)
      const indexes = (p) => (ptrInfo.acc || []).some((a) => a.on === name && a.ix?.[0] === "n" && a.ix[1] === p);
      const ptrs: { name: string; idx: number; probe?: boolean; meta?: boolean }[] = windowEnds(ptrInfo.idx[name] || [], ints)
        .filter((p) => ints.has(p))
        .map((p) => ({ name: p, idx: ints.get(p) }))
        .filter(
          (p) =>
            p.idx >= 0 && (p.idx < len || (p.idx === len && (indexes(p.name) || (before.has(p.name) && before.get(p.name) !== p.idx)))),
        );
      for (const l of looks) {
        if (l.on === name && l.label && Number.isInteger(l.idx) && l.idx >= 0 && l.idx < len)
          ptrs.push({ name: l.label, idx: l.idx, probe: true });
      }
      let kind = kindOf(v, heap, ptrs, name);
      if (kind === "scalar") continue;
      if (shared && ((isRef(v) && shared.has(v.r)) || kind === "nodes")) {
        asChip.add(name); // (a caller's nodes are drawn in the current call's picture)
        continue;
      }
      // how the code uses the list picks a richer picture (static, from the code: see analyse() in viz/tracer.py)
      const o0 = objOf(v, heap);
      if (o0 && (o0.t === "list" || o0.t === "deque") && ["array", "grid", "rows"].includes(kind)) {
        if ((ptrInfo.heaps || []).includes(name)) kind = "heap";
        else if ((ptrInfo.queues || []).includes(name))
          kind = "queue"; // (a deque used at both ends is a queue, not a stack)
        else if ((ptrInfo.stacks || []).includes(name)) kind = "stack";
        else if (o0.t === "deque") kind = "queue";
        else if (kind === "grid" && isIntervals(o0, heap, name, vars)) kind = "intervals";
        else if (kind === "grid" && isRef(v) && !isRefGridInStack(v.r, stack, result.pointers, name)) {
          kind = "rows"; // not indexed as a grid anywhere, so it's a collection
        }
      }
      if (isRef(v) && shownRefs.has(v.r)) {
        const owner = [...fe.views.values()].find((x) => x.ref === v.r);
        if (owner) owner.alias.add(name);
        continue;
      }
      if (kind === "nodes" && isRef(v) && [...shownRefs].some((r: any) => heap[r] && isNode(heap[r]))) continue; // one picture for all nodes
      if (isRef(v)) shownRefs.add(v.r);
      seenNames.add(name);
      // (all the call's nodes are one picture, whichever variable names it now: when that one becomes None, as `head` does at the end of
      // `while head`, the picture stays, with its nodes in their places)
      const key = kind === "nodes" ? NODES : name;
      seenNames.add(key);
      let item = fe.views.get(key);
      if (!item || item.kind !== kind) {
        item?.wrap.remove();
        const VIEWS = {
          graph: GraphView,
          rows: RowsView,
          grid: GridView,
          dict: DictView,
          set: SetView,
          nodes: NodesView,
          array: ArrayView,
          chars: ArrayView,
          queue: ArrayView,
          heap: HeapView,
          stack: StackView,
          intervals: IntervalsView,
        };
        const view = kind === "obj" ? null : new VIEWS[kind]();
        const label = h("div.vz-sname");
        const wrap = h("div.vz-struct", {}, label);
        if (view) wrap.append(h("div.vz-scroll", {}, view.el));
        else wrap.append(h("div.vz-objbody"));
        item = { kind, view, wrap, label, alias: new Set() };
        fe.views.set(key, item);
        if (animate) wrap.classList.add("enter");
      }
      if (fe.structs.children[order] !== item.wrap) fe.structs.insertBefore(item.wrap, fe.structs.children[order] || null);
      order++;
      item.ref = isRef(v) ? v.r : null;
      item.alias = new Set();
      const o = objOf(v, heap);
      const changedRef = prevFrame && (prevFrame.loc.find(([k]) => k === name) || [])[1];
      const reassigned = animate && changedRef !== undefined && isRef(changedRef) && isRef(v) && changedRef.r !== v.r;
      if (reassigned) flash(item.wrap, "chg-box");
      if (kind === "array" || kind === "chars") {
        const items = typeof v === "string" ? [...v] : o.v.map((x) => cellText(x, heap));
        const nums = typeof v !== "string" && o.v.length > 1 && o.v.every((x) => typeof x === "number") ? o.v : null;
        // the items the test that ran compared, the two it just swapped; sorting code draws its numbers as bars, with a bracket under
        // the ones already where they'll end up
        const marks: Record<string, any> = { why: {} };
        if (cmp?.cells.has(name)) marks.cmp = new Set([...cmp.cells.get(name)].map((x) => (x < 0 ? x + items.length : x)));
        const was = objOf(before.get(name), prevHeap);
        const sw =
          animate && was?.v && isRef(v) && (before.get(name) as any)?.r === v.r
            ? swapOf(
                was.v.map((x) => cellText(x, prevHeap)),
                items,
              )
            : null;
        if (isTop && sw) marks.swp = new Set(sw);
        const sorting = (ptrInfo.swaps || []).includes(name);
        const sorted = isTop && nums && sorts.has(name) && sorting ? sortedRuns(nums) : [];
        // what the line that ran read and wrote, what isn't written yet (a DP array filling up), and the items whose index is kept in
        // another list (a monotonic stack of indexes)
        const ref = isRef(v) ? v.r : `s:${name}`;
        if (isTop) Object.assign(marks, touched(ref));
        const blank = sorting
          ? null
          : unfilled(
              ref,
              name,
              frame,
              items.map((t, k) => [k, t]),
            );
        if (blank) marks.unfilled = blank;
        const held = heldBy(ptrInfo, name, valuesByName, heap, items.length);
        if (held) {
          marks.held = held[1];
          marks.why.held = `in ${held[0]}`;
        }
        // in a caller frame: which cells were passed as a slice to the callee (worked out afresh each step: once the call returns, no mark)
        item.sliceParam = null;
        if (!isTop && stack.length > 0) {
          const calleeIdx = stack.findIndex((f) => f.id === frame.id) + 1;
          if (calleeIdx > 0 && calleeIdx < stack.length) {
            const callee = stack[calleeIdx];
            const pausedLine = code[frame.line - 1]?.trim() || "";
            const calleeNode = callOf.get(callee.id);
            if (calleeNode) {
              // extract the call: find function_name(...) or obj.method(...)
              const inner = callArgs(pausedLine, calleeNode.fn);
              if (inner !== null) {
                const args = splitArgs(inner);
                // get callee's parameters: first locals at the call step are parameters (in order)
                const calleeVars = variables(callee, heap);
                const params = calleeVars.filter(([k]) => k !== "self" && k !== "this").slice(0, args.length);
                // match each argument with its parameter
                for (let i = 0; i < Math.min(args.length, params.length); i++) {
                  const arg = args[i];
                  const [paramName, paramVal] = params[i];
                  const slice = parseSlice(arg, SYN.js);
                  if (slice && slice.name === name) {
                    // evaluate bounds
                    const lo = evalBound(slice.lo, ints, items.length, name);
                    const hi = evalBound(slice.hi, ints, items.length, name);
                    if (lo !== null && hi !== null && lo >= 0 && hi <= items.length && lo < hi) {
                      // cross-check: callee's parameter values should match caller's slice
                      const calleeItems =
                        typeof paramVal === "string" ? [...paramVal] : objOf(paramVal, heap)?.v?.map((x) => cellText(x, heap));
                      if (calleeItems && calleeItems.length === hi - lo && items.slice(lo, hi).every((x, j) => x === calleeItems[j])) {
                        marks.slice = new Set([...Array(hi - lo)].map((_, j) => lo + j));
                        item.sliceParam = paramName;
                        break;
                      }
                    }
                  }
                }
              }
            }
          }
        }
        if (item.sliceParam) marks.why.slice = `passed as ${item.sliceParam}`;
        const past = bad && bad.on === name && Number.isInteger(bad.at) && (bad.at >= items.length || bad.at < -items.length) ? bad : null;
        item.view.update(items, ptrs, animate && !reassigned, nums, !!nums && sorting, [], marks, sorted, past);
        // track variables drawn as pointers (skip probes)
        ptrs.filter((p) => !p.probe).forEach((p) => drawnAsPointer.add(p.name));
      } else if (kind === "queue") {
        const items = o.v.map((x) => itemText(x, heap));
        const meta = items.length
          ? [{ name: "front", idx: 0, meta: true }, ...(items.length > 1 ? [{ name: "back", idx: items.length - 1, meta: true }] : [])]
          : [];
        item.view.update(items, ptrs, animate && !reassigned, null, false, meta);
      } else if (kind === "heap")
        item.view.update(
          o.v.map((x) => itemText(x, heap)),
          ptrs,
          animate && !reassigned,
        );
      else if (kind === "stack")
        item.view.update(
          o.v.map((x) => itemText(x, heap)),
          animate && !reassigned,
        );
      else if (kind === "intervals") {
        item.view.update(
          o.v.map((x) => objOf(x, heap).v),
          new Set(ptrs.map((p) => p.idx)),
          animate && !reassigned,
        );
      } else if (kind === "grid") {
        const rows = o.v.map((r) => objOf(r, heap).v.map((x) => cellText(x, heap)));
        const g = ptrInfo.grid[name];
        let cur = null;
        let curVars = null;
        if (g) {
          const r = g[0].find((p) => ints.has(p) && ints.get(p) >= 0 && ints.get(p) < rows.length);
          const c = g[1].find((p) => ints.has(p) && ints.get(p) >= 0 && ints.get(p) < (rows[0] || []).length);
          if (r !== undefined && c !== undefined) {
            cur = [ints.get(r), ints.get(c)];
            curVars = [r, c];
          }
        }
        const marks: Record<string, any> = { why: {} };
        if (cmp?.grid.has(name)) marks.cmp = cmp.grid.get(name);
        if (isTop) Object.assign(marks, touched(v.r));
        const blank = unfilled(
          v.r,
          name,
          frame,
          rows.flatMap((row, r) => row.map((_, c) => `${r},${c}`)),
        );
        if (blank) marks.unfilled = blank;
        // a recursion over the grid (flood fill, word search): the cells its callers are at, the way down to this call
        if (isTop && g) {
          const path = new Set();
          for (const f of stack.slice(0, -1)) {
            if (f.fn !== frame.fn) continue;
            const loc = new Map(f.loc);
            const r = g[0].map((p) => loc.get(p)).find(Number.isInteger),
              c = g[1].map((p) => loc.get(p)).find(Number.isInteger);
            if (r !== undefined && c !== undefined && r >= 0 && r < rows.length && c >= 0 && c < (rows[0] || []).length)
              path.add(`${r},${c}`);
          }
          if (path.size) marks.path = path;
        }
        // a visited set of (r, c), and a queue / stack of them (a BFS over a grid)
        for (const [n2, v2] of vars) {
          const o2 = objOf(v2, heap);
          if (!o2 || n2 === name || !o2.v) continue;
          const which = o2.t === "set" ? "seen" : o2.t === "deque" || frontierNames(ptrInfo).has(n2) ? "front" : null;
          const cells = which && !marks[which] ? cellsIn(o2, heap, rows.length, (rows[0] || []).length) : null;
          if (!cells) continue;
          marks[which] = cells;
          marks.why[which] = `in ${n2}`;
        }
        item.view.update(rows, cur, animate, marks, gridAxes(ptrInfo, g, valuesByName, rows.length, (rows[0] || []).length), curVars);
        // track variables drawn as grid coordinates
        if (curVars) curVars.forEach((v) => drawnAsPointer.add(v));
      } else if (kind === "dict") {
        const keyVarNames = ptrInfo.keys[name] || [];
        const keyVars = keyVarNames.filter((k) => valuesByName.has(k)).map((k) => keyOf(valuesByName.get(k), o, heap));
        keyVars.push(...looks.filter((l) => l.on === name).map((l) => l.key));
        // build hotVars for hover linking (map key to variable name)
        const hotVars = keyVarNames
          .filter((k) => valuesByName.has(k))
          .map((k) => ({ key: keyOf(valuesByName.get(k), o, heap), varName: k }));
        item.view.update(
          o.kv.map(([k, x]) => [keyOf(k, o, heap), fmt(x, heap)]),
          new Set(keyVars),
          animate,
          looks.filter((l) => l.on === name && l.miss).map((l) => l.key),
          hotVars,
        );
        // track variables drawn as dict keys
        keyVarNames.forEach((k) => drawnAsPointer.add(k));
      } else if (kind === "graph") {
        const g = adjacency(o, heap, name);
        const labels = new Map();
        for (const p of ptrs) labels.set(String(p.idx), [...(labels.get(String(p.idx)) || []), p.name]);
        for (const k of ptrInfo.keys[name] || [])
          if (valuesByName.has(k)) {
            const key = keyOf(valuesByName.get(k), o, heap);
            if (!labels.get(key)?.includes(k)) labels.set(key, [...(labels.get(key) || []), k]);
          }
        const state = graphState(g, o, name, vars, heap, ptrInfo, valuesByName, labels);
        item.view.update(g, labels, animate, state);
        // track variables drawn as graph labels
        labels.forEach((names) => names.forEach((n) => drawnAsPointer.add(n)));
      } else if (kind === "rows") {
        item.view.update(
          o.v.map((r) => objOf(r, heap).v.map((x) => fmt(x, heap))),
          new Set(ptrs.map((p) => p.idx)),
          animate,
        );
      } else if (kind === "set")
        item.view.update(
          o.v.map((x) => fmt(x, heap)),
          animate,
          new Set(looks.filter((l) => l.on === name).map((l) => l.key)),
          looks.filter((l) => l.on === name && l.miss).map((l) => l.key),
        );
      else if (kind === "nodes") {
        const roots = [...outerNodes, ...(o.t === "list" ? o.v.filter(isRef).map((x) => x.r) : [v.r])]; // outer frames first: the whole tree
        for (const [, x] of vars) {
          const xo = objOf(x, heap);
          if (xo && isNode(xo)) roots.push(x.r);
          if (xo && xo.t === "dict") xo.kv.forEach(([, y]) => isRef(y) && isNode(heap[y.r]) && roots.push(y.r));
          // (nodes kept in a list, a stack or a queue: drawn even when no variable reaches them)
          if (xo && ["list", "tuple", "deque"].includes(xo.t)) xo.v.forEach((y) => isRef(y) && isNode(heap[y.r]) && roots.push(y.r));
        }
        item.view.update(roots, heap, nodeLabels, animate, new Set(outerNodes));
        // track variables drawn as node labels
        nodeLabels.forEach((names) => names.forEach((n) => drawnAsPointer.add(n)));
      } else if (kind === "obj") {
        item.wrap.lastChild.replaceChildren(...o.a.map(([k, x]) => h("span.vz-chip", { textContent: `${k} = ${fmt(x, heap)}` })));
      }
      const names = [name, ...item.alias];
      // the name, and a class's name (MinStack); the type and size are in its tooltip
      let descriptor = "";
      if (typeof v === "string") {
        descriptor = `${SYN.js ? "string" : "str"} · ${v.length}`;
      } else if (o) {
        const typeName = o.cls || SYN.names[o.t] || o.t;
        const count = o.n !== undefined ? ` · ${o.n}` : "";
        descriptor = `${typeName}${count}`;
      }
      // an empty container is a word on its name line, not a box
      const isEmpty =
        !!o && ["array", "chars", "queue", "stack", "heap", "set", "dict"].includes(kind) && (o.kv ?? o.v ?? [0]).length === 0;
      // a structure is active when it's touched by the current line (read, written, compared, looked up, or changed)
      let hasActivity = false;
      if (isTop) {
        const ref = isRef(v) ? v.r : `s:${name}`;
        const t = touched(ref);
        const isLookedUp = looks.some((l) => l.on === name);
        const isCompared = cmp?.vars.has(name) || cmp?.cells.has(name) || cmp?.grid.has(name);
        const prevValue = before.get(name);
        const changed =
          animate &&
          prevValue !== undefined &&
          (isRef(v) && isRef(prevValue) ? v.r !== prevValue.r : fmt(v, heap) !== fmt(prevValue, prevHeap));
        hasActivity = !!(t.rd || t.wr || isLookedUp || isCompared || changed);
      }
      item.wrap.classList.toggle("active", hasActivity);
      // size class for responsive layout: big structures span full width, small ones can sit side by side
      const cells = typeof v === "string" ? v.length : (o?.v?.length ?? 0);
      const sizeCls =
        ["graph", "grid", "nodes", "heap", "intervals"].includes(kind) || (["array", "chars", "queue"].includes(kind) && cells > 12)
          ? "vz-big"
          : "vz-small";
      item.wrap.classList.toggle("vz-big", sizeCls === "vz-big");
      item.wrap.classList.toggle("vz-small", sizeCls === "vz-small");
      item.label.replaceChildren(
        ...[
          h("b", { textContent: names.join(" = "), title: descriptor }),
          o?.cls && h("span", { textContent: o.cls }),
          isEmpty && h("span.vz-empty", { textContent: "empty" }),
        ].filter(Boolean),
      );
      // hide the body when empty
      const scroll = item.wrap.querySelector(".vz-scroll, .vz-objbody");
      if (scroll) scroll.style.display = isEmpty ? "none" : "";
    }
    // when the current call has no node variables (e.g. root is None) but outer frames do, still draw the tree (in the same picture)
    if (isTop && outerNodes.length > 0 && !seenNames.has(NODES)) {
      const key = NODES;
      seenNames.add(key);
      // find the outermost caller's variable name for these nodes
      let outerName = "";
      for (const f of stack.slice(0, -1)) {
        for (const [n, v] of f.loc) {
          const o = objOf(v, heap);
          if (o && isNode(o)) {
            outerName = n;
            break;
          }
        }
        if (outerName) break;
      }
      let item = fe.views.get(key);
      if (!item || item.kind !== "nodes") {
        item?.wrap.remove();
        const view = new NodesView();
        const label = h("div.vz-sname");
        const wrap = h("div.vz-struct", {}, label, h("div.vz-scroll", {}, view.el));
        item = { kind: "nodes", view, wrap, label, alias: new Set() };
        fe.views.set(key, item);
        if (animate) wrap.classList.add("enter");
      }
      if (fe.structs.children[order] !== item.wrap) fe.structs.insertBefore(item.wrap, fe.structs.children[order] || null);
      order++;
      item.view.update(outerNodes, heap, nodeLabels, animate, new Set(outerNodes));
      const o = heap[outerNodes[0]];
      const typeText = o ? `${o.cls || "TreeNode"} · the callers' tree` : "";
      item.label.replaceChildren(h("b", { textContent: outerName }), h("span", { textContent: typeText }));
    }
    // numbers the code uses with bit operators also get their bits drawn
    for (const [name, v] of vars) {
      if (!(ptrInfo.bits || []).includes(name) || !Number.isInteger(v) || Math.abs(v) >= 2 ** 40) continue;
      const key = `#bits:${name}`;
      seenNames.add(key);
      let item = fe.views.get(key);
      if (!item) {
        const view = new BitsView();
        const label = h("div.vz-sname", {}, h("b", { textContent: name }), h("span", { textContent: "bits" }));
        const wrap = h("div.vz-struct", {}, label, h("div.vz-scroll", {}, view.el));
        item = { kind: "bits", view, wrap, label, alias: new Set() };
        fe.views.set(key, item);
        if (animate) wrap.classList.add("enter");
      }
      if (fe.structs.children[order] !== item.wrap) fe.structs.insertBefore(item.wrap, fe.structs.children[order] || null);
      order++;
      item.view.update(v, animate);
      item.label.lastChild.textContent = `bits · ${v}`;
    }
    for (const [name, item] of fe.views)
      if (!seenNames.has(name)) {
        item.wrap.remove();
        fe.views.delete(name);
      }
    // scalar chips (numbers, strings, None, booleans), nodes as their label, and a caller's structures drawn in the current call
    const chipSeen = new Set();
    for (const [name, v] of vars) {
      if (seenNames.has(name)) continue;
      if (!asChip.has(name) && isRef(v) && objOf(v, heap) && !isNode(objOf(v, heap)) && kindOf(v, heap) !== "scalar") continue; // shown as an alias of a picture
      chipSeen.add(name);
      let c = fe.chips.get(name);
      const isPointer = drawnAsPointer.has(name);
      if (!c) {
        c = h("span.vz-var", { tabIndex: 0 }, h("b", { textContent: name }), h("span"));
        if (animate) c.classList.add("enter");
        fe.chips.set(name, c);
      }
      c.classList.remove("gone");
      // a long value (a long string, a big list) is cut short so one variable can't take over the row; the tooltip has it whole
      const full = fmt(v, heap);
      const text = clip(full, asChip.has(name) ? 28 : 48);
      c.title = text === full ? "" : full;
      // a value's room only grows: a shorter value doesn't move the variables after it
      const width = Math.min(text.length, 24);
      if (width > (chipRoom.get(c) || 0)) {
        chipRoom.set(c, width);
        /** @type {HTMLElement} */ c.lastChild.style.minWidth = `${width}ch`;
      }
      const changed = before.has(name) && fmt(before.get(name), prevHeap) !== full;
      c.classList.toggle("cmp", !!cmp?.vars.has(name));
      c.classList.toggle("pointer", isPointer); // add class for static cue
      c.dataset.var = name; // add data-var for hover linking
      // written at this step: a variable that's new in this call, or whose value changed (from the values, not from whether the chip
      // was just made: a caller's node becomes a chip when it calls, and that's no change)
      c.classList.toggle("wr", !!prevFrame && (!before.has(name) || changed));
      if (c.lastChild.textContent !== text) {
        c.lastChild.textContent = text;
        if (animate && changed) flash(c);
      }
    }
    // a variable keeps its place in the row for the whole call: one out of scope here (a JavaScript loop's `const`, between passes) is
    // greyed, not dropped; one now drawn as a picture goes
    for (const [name, c] of fe.chips)
      if (valuesByName.has(name) && !chipSeen.has(name)) {
        c.remove();
        fe.chips.delete(name);
      } else if (!valuesByName.has(name)) {
        c.classList.add("gone");
        c.classList.remove("wr", "cmp");
        c.title = "not in scope at this line";
      }
    [...fe.chips.values()].forEach((c, k) => fe.scalars.children[k] !== c && fe.scalars.insertBefore(c, fe.scalars.children[k] || null));
  }

  // A new trace to replay (the code's lines, for the captions). false when it has no steps (the input called none of the code).
  function load(r, lines: string[]) {
    stop();
    result = r;
    code = lines;
    hint = null;
    frameEls.forEach((fe) => fe.el.remove());
    frameEls.clear();
    varBar.replaceChildren();
    freeRoom();
    framePref.clear();
    lastTop = null;
    const tree = callTree(r.steps);
    callOf = new Map();
    const walk = (n) =>
      n.children.forEach((c) => {
        callOf.set(c.id, c);
        walk(c);
      });
    walk(tree);
    sorts = new Set(
      (r.conds || []).flatMap((c) => {
        const on = c.ops.filter((o) => o.ix).map((o) => o.on);
        return on.filter((x, k) => on.indexOf(x) !== k);
      }),
    );
    calls.build(tree);
    callSum =
      tree.calls < 2
        ? ""
        : `${tree.calls} calls${tree.repeats ? ` · ${tree.repeats} redo an earlier call (dashed): a memo / cache would save the ${tree.saved} calls they make` : ""}`;
    codeTree.build(r.outline, code);
    if (!r.steps.length) {
      story = { frames: [], chapters: [], entry: null };
      effects = [];
      stage.replaceChildren();
      varBar.replaceChildren();
      recursive = false; // (no call tree over nothing: the last run's pane goes)
      layout();
      return false;
    }
    story = buildStory(r, code);
    effects = story.effects;
    fk = 0;
    i = story.frames[0]?.i ?? 0;
    recursive = r.steps.some((st) => new Set(st.stack.map((f) => f.fn)).size < st.stack.length);
    // (no structure in any call at any step: the call tree can take most of the column)
    right.toggleAttribute(
      "data-light",
      recursive && !r.steps.some((st) => st.stack.some((f) => variables(f, st.heap).some(([, v]) => kindOf(v, st.heap) !== "scalar"))),
    );
    layout();
    return true;
  }
  function destroy() {
    stop();
    clearTimeout(calm);
    resized.disconnect();
    right.removeEventListener("mouseover", linkOn);
    right.removeEventListener("focusin", linkOn);
    right.removeEventListener("mouseout", linkOff);
    right.removeEventListener("focusout", linkOff);
    listeners.clear();
  }
  layout();
  return {
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getSnapshot: () => view,
    load,
    clear,
    goFrame: (k: number) => goFrame(k),
    jump,
    toggle,
    stop,
    setSpeed,
    jumpToLine,
    key,
    destroy,
  };
}
