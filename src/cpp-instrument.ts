// Reads C++ with tree-sitter (vendor/tree-sitter) and rewrites it so that running it reports every step (see vz.hpp): the real compiler
// then runs the real program, so every type, every integer's width and every pointer is C++'s own, never guessed here.
//
// Insertions never add a line break, so a line in the trace is a line of the code:
//   VZ_F("fn", line, params...);   at the top of each function body (its call, and its return when the scope ends)
//   VZ_S(line, vars...);           before each statement, with the variables in scope there
//   a returned value is logged and the return left as written: `vz::ret(line, x);` before `return x;`, `vz::R2(line, (e))` around any other
//                                  expression (no type needed), `vz::R<T>(line, {..})` for a braced list (the function's type); not in void functions
//   `{ VZ_S(...); stmt }`          for a body that is a single statement (`if (x) return;`)
//   a friend declaration and a vz_visit(): after each class, the list of its fields (how a value of the class is shown)
// Not instrumented (they run, but show no steps): lambdas, operators, destructors, constexpr functions, templates' classes, and
// functions nested in a class that is nested in another.
//
// Also here, from the same tree: the code as a tree of statements (outline), which variables index which containers (analyse), the
// body of the generated main for the input box (driverMain), and a call to start with (suggest).
import { Parser, Language, type Node } from "./vendor/tree-sitter/web-tree-sitter.js";

export interface Item {
  t: string;
  l: number;
  e: number;
  c: Item[];
}
/** The record the panel reads for each function (the one tracer.js and tracer.py write; C++ fills in the first four and the stacks, queues and heaps). */
export interface Pointers {
  idx: Record<string, string[]>;
  keys: Record<string, string[]>;
  grid: Record<string, string[][]>;
  probes: unknown[];
  bits: string[];
  heaps: string[];
  acc: unknown[];
  iters: Record<string, unknown>;
  holds: Record<string, unknown>;
  stacks: string[];
  queues: string[];
  inplace: string[];
  swaps: string[];
}

let ready: Promise<Parser> | null = null;
/** The C++ parser, loaded once. `readGrammar` gives the bytes of vendor/tree-sitter/tree-sitter-cpp.wasm (a fetch in the browser, readFile in Node). */
export function loadParser(readGrammar: () => Promise<Uint8Array>): Promise<Parser> {
  return (ready ||= (async () => {
    await Parser.init({ locateFile: (f) => new URL(`./vendor/tree-sitter/${f}`, import.meta.url).href });
    const parser = new Parser();
    parser.setLanguage(await Language.load(await readGrammar()));
    return parser;
  })().catch((e) => {
    ready = null; // a failed start is tried again on the next run
    throw e;
  }));
}

const line = (n: Node) => n.startPosition.row + 1;
const kids = (n: Node) => n.namedChildren.filter((c) => c.type !== "comment");
const field = (n: Node, f: string) => n.childForFieldName(f);
const uniq = (xs: string[]) => [...new Set(xs)];

// ---------------------------------------------------------------- names
/** The variables a declarator declares: `x`, `*next`, `&nums`, `dp[3]`, `x = 1`, `[a, b]` (a structured binding). A function declarator (a prototype) declares none. */
function declNames(d: Node | null): string[] {
  if (!d) return [];
  switch (d.type) {
    case "identifier":
    case "field_identifier":
      return [d.text];
    case "init_declarator":
    case "pointer_declarator":
    case "reference_declarator":
    case "array_declarator":
    case "parenthesized_declarator":
    case "attributed_declarator":
      return declNames(field(d, "declarator") ?? kids(d).find((c) => /declarator$|identifier$/.test(c.type)) ?? null);
    case "structured_binding_declarator":
      return kids(d)
        .filter((c) => c.type === "identifier")
        .map((c) => c.text);
    default:
      return [];
  }
}
/** The names a `declaration` / `field_declaration` / parameter declares. */
const namesOf = (/** @type {Node} */ n) => n.childrenForFieldName("declarator").flatMap(declNames);
/** The names in an `if (...)` / `while (...)` condition that declares a variable (`if (int q = f())`). */
function clauseNames(/** @type {Node | null} */ c) {
  if (!c || c.type !== "condition_clause") return [];
  return kids(c).flatMap((x) => (x.type === "declaration" ? namesOf(x) : []));
}
const paramNames = (/** @type {Node} */ params) =>
  kids(params).flatMap((p) => (p.type === "parameter_declaration" || p.type === "optional_parameter_declaration" ? namesOf(p) : []));

const isStatic = (/** @type {Node} */ c) => c.type === "storage_class_specifier" && c.text === "static";

const LOOPS = new Set(["for_statement", "for_range_loop", "while_statement", "do_statement"]);
/** [bound, moving]: the names a function binds, and the ones among them that move during a call: a loop's variable, one changed with
 * += / ++ or by a lambda in it, declared or assigned more than once or inside a loop (as tracer.py's movement()). A name bound once and
 * never changed keeps one value through a call: a size, an offset. */
function movement(body: Node, params: string[]): [Set<string>, Set<string>] {
  const count = new Map<string, number>(),
    moving = new Set<string>();
  const bind = (names: string[], moves: boolean) =>
    names.forEach((x) => {
      count.set(x, (count.get(x) || 0) + 1);
      if (moves) moving.add(x);
    });
  const changed = (n: Node) =>
    n.type === "update_expression" ? [field(n, "argument")] : n.type === "assignment_expression" ? [field(n, "left")] : [];
  const ids = (xs: (Node | null)[]) => xs.filter((x): x is Node => x?.type === "identifier").map((x) => x.text);
  bind(params, false);
  (function visit(n: Node, inLoop: boolean) {
    for (const c of n.namedChildren) {
      if (c.type === "lambda_expression") {
        (function inner(x: Node) {
          ids(changed(x)).forEach((y) => moving.add(y)); // (a lambda that changes a name it captured)
          x.namedChildren.forEach(inner);
        })(c);
        continue;
      }
      const loop = inLoop || LOOPS.has(n.type);
      if (c.type === "declaration") bind(namesOf(c), loop);
      else if (c.type === "for_range_loop") bind(declNames(field(c, "declarator")), true);
      else if (c.type === "assignment_expression") bind(ids([field(c, "left")]), loop || field(c, "operator")?.text !== "=");
      else if (c.type === "update_expression") bind(ids([field(c, "argument")]), true);
      visit(c, loop);
    }
  })(body, false);
  for (const [x, k] of count) if (k > 1) moving.add(x);
  return [new Set(count.keys()), moving];
}
/** A midpoint: (lo + hi) / 2, lo + (hi - lo) / 2, (lo + hi) >> 1: halving something made of two different names (k - k / 2 isn't one). */
function midpoint(n: Node) {
  let halves = false;
  const names = new Set<string>();
  (function look(x: Node) {
    if (x.type === "binary_expression") {
      const op = field(x, "operator")?.text,
        r = field(x, "right")?.text;
      if ((op === "/" && r === "2") || (op === ">>" && r === "1")) halves = true;
    }
    if (x.type === "identifier") names.add(x.text);
    x.namedChildren.forEach(look);
  })(n);
  return halves && names.size >= 2;
}
/** What a function definition is: its name, parameters, the class it belongs to, and how its returned values are logged.
 * @param {Node} fn */
function fnInfo(fn) {
  let d = field(fn, "declarator");
  let ptr = 0,
    ref = false;
  while (d && d.type !== "function_declarator") {
    if (d.type === "pointer_declarator") ptr++;
    else if (d.type === "reference_declarator") ref = true;
    d = field(d, "declarator") ?? kids(d).find((c) => /declarator$/.test(c.type)) ?? null;
  }
  if (!d) return null;
  let nm = field(d, "declarator");
  let owner = null;
  if (nm?.type === "qualified_identifier") {
    owner = field(nm, "scope")?.text.split("::").pop() ?? null;
    nm = field(nm, "name");
  }
  if (!nm || (nm.type !== "identifier" && nm.type !== "field_identifier")) return null; // operators, destructors, conversions
  const type = field(fn, "type");
  const specifiers = fn.children.filter((c) => c.type === "type_qualifier").map((c) => c.text);
  if (specifiers.some((s) => /^(constexpr|consteval)$/.test(s))) return null; // (a hook in one makes it never constant)
  // the type as written, qualifiers too (`const char *`): a braced list is returned as that type
  const text = type ? [...specifiers.filter((s) => /^(const|volatile)$/.test(s)), type.text].join(" ") + "*".repeat(ptr) : "";
  const isVoid = !type || (type.text === "void" && !ptr);
  const paramList = field(d, "parameters");
  return {
    name: nm.text,
    owner,
    paramList,
    params: paramList ? paramNames(paramList) : [],
    isStatic: fn.children.some(isStatic),
    isVoid,
    // `return {a, b};` needs the type; any other expression is passed through vz::R2, which doesn't (not for decltype(auto): R2 may return a reference)
    ret: type && !ref && !isVoid && !/\b(auto|decltype)\b/.test(text) ? text : null,
    forward: !isVoid && !/\bdecltype\b/.test(text),
    hasType: !!type,
  };
}

// ---------------------------------------------------------------- the whole program: classes, globals, functions
/** @typedef {{ name: string, fields: string[], statics: Set<string>, body: Node, end: number }} Cls */
/** @param {Node} root */
function survey(root) {
  /** @type {Map<string, Cls>} */ const classes = new Map();
  /** @type {{ name: string, at: number }[]} */ const globals = [];
  /** @type {{ fn: Node, info: NonNullable<ReturnType<typeof fnInfo>>, cls: Cls | null }[]} */ const fns = [];
  /** @type {Cls[]} */ const described = [];
  const fieldsOf = (/** @type {Node} */ body) =>
    kids(body)
      .filter((m) => m.type === "field_declaration" && !m.children.some((x) => x.type === "storage_class_specifier" && x.text === "static"))
      .flatMap(namesOf);
  /** @param {Node} scope @param {boolean} top */
  function visit(scope, top) {
    for (const c of kids(scope)) {
      if (c.type === "class_specifier" || c.type === "struct_specifier") {
        const body = field(c, "body"),
          name = field(c, "name")?.text;
        if (!body || !name) continue;
        /** @type {Cls} */ const cls = { name, fields: fieldsOf(body), statics: new Set(), body, end: c.endIndex };
        classes.set(name, cls);
        if (top) described.push(cls);
        for (const m of kids(body)) {
          const info = m.type === "function_definition" ? fnInfo(m) : null;
          if (info) {
            fns.push({ fn: m, info, cls });
            if (info.isStatic) cls.statics.add(info.name);
          } else if (m.type === "field_declaration" && m.children.some(isStatic)) {
            // a static method declared here, defined outside (it has no `this`, so no fields to show)
            for (const d of m.childrenForFieldName("declarator"))
              if (d.type === "function_declarator") cls.statics.add(field(d, "declarator")?.text ?? "");
          }
        }
      } else if (c.type === "function_definition") {
        const info = fnInfo(c);
        if (info) fns.push({ fn: c, info, cls: null });
      } else if (c.type === "template_declaration") {
        const f = kids(c).find((x) => x.type === "function_definition");
        const info = f && fnInfo(f);
        if (f && info) fns.push({ fn: f, info, cls: null });
      } else if (c.type === "namespace_definition" || c.type === "linkage_specification") {
        const body = field(c, "body");
        if (body) visit(body, false);
      } else if (/^preproc_(if|ifdef|elif|elifdef|elifndef|else)$/.test(c.type)) {
        visit(c, top); // (what is inside #ifdef / #if is code too)
      } else if (c.type === "declaration" && top) {
        const storage = c.children.some((x) => x.type === "storage_class_specifier" && x.text === "extern");
        if (!storage) for (const name of namesOf(c)) globals.push({ name, at: c.startIndex });
      }
    }
  }
  visit(root, true);
  return { classes, globals, fns, described };
}

// ---------------------------------------------------------------- the rewrite
const HOOKED = new Set([
  "expression_statement",
  "declaration",
  "return_statement",
  "if_statement",
  "for_statement",
  "for_range_loop",
  "while_statement",
  "do_statement",
  "switch_statement",
  "break_statement",
  "continue_statement",
  "goto_statement",
]);
/** `vector<int> b(a);` reads as a function prototype (b, taking an `a`) to a parser that doesn't know `a` is a variable. Inside a function it is a
 * variable, built from `a`: a declarator whose parameters are only bare type-like names. (`int g(int);` and `Foo f();` stay prototypes.) */
function looksLikeInit(/** @type {Node} */ d) {
  if (d.type !== "function_declarator") return false;
  const params = kids(field(d, "parameters") ?? d).filter((c) => c.type === "parameter_declaration");
  return params.length > 0 && params.every((p) => !field(p, "declarator") && field(p, "type")?.type === "type_identifier");
}
/** The variables a local declaration makes (see looksLikeInit). */
const localNames = (/** @type {Node} */ n) =>
  n.childrenForFieldName("declarator").flatMap((d) => (looksLikeInit(d) ? declNames(field(d, "declarator")) : declNames(d)));
/** A declaration that is only a type (`struct P {...};`) or a prototype has no run-time effect: no hook. */
const definesOnly = (/** @type {Node} */ d) => {
  const t = field(d, "type");
  if (t && /^(class|struct|union|enum)_specifier$/.test(t.type) && field(t, "body")) return true;
  const ds = d.childrenForFieldName("declarator");
  return ds.length > 0 && ds.every((x) => x.type === "function_declarator" && !looksLikeInit(x));
};

/** @param {Node} root @param {string} code */
export function instrument(root, code) {
  /** @type {{ at: number, text: string }[]} */ const edits = [];
  const insert = (/** @type {number} */ at, /** @type {string} */ text) => edits.push({ at, text });
  const { classes, globals, fns, described } = survey(root);

  for (const { fn, info, cls } of fns) {
    const body = field(fn, "body");
    if (!body || body.type !== "compound_statement") continue;
    const owner = cls ?? (info.owner ? classes.get(info.owner) : undefined);
    const members = info.isStatic || owner?.statics.has(info.name) ? [] : (owner?.fields ?? []);
    const globalNames = globals.filter((g) => g.at < fn.startIndex).map((g) => g.name);
    /** the names the code can see at a point: its own variables (parameters first), then the class's fields, then globals */
    const visible = (scopes: string[][]) => uniq([...scopes.flat(), ...members, ...globalNames]).filter((n) => !n.startsWith("__"));
    const hook = (at: Node, scopes: string[][]) => `VZ_S(${[line(at), ...visible(scopes)].join(", ")});`;

    /** a body that is one statement gets braces to hold its hook */
    const single = (/** @type {Node} */ s, /** @type {string[][]} */ scopes) => {
      insert(s.startIndex, `{ ${hook(s, scopes)} `);
      statement(s, scopes);
      insert(s.endIndex, " }");
    };
    const bodyOf = (/** @type {Node | null} */ b, /** @type {string[][]} */ scopes, loop = false) => {
      if (!b) return;
      if (b.type !== "compound_statement") single(b, scopes);
      else if (loop && kids(b).length === 0) insert(b.startIndex + 1, ` ${hook(b, scopes)} `);
      else block(b, scopes);
    };
    /** the statements of a `{}`, each preceded by a hook; a declaration's names are in scope after it */
    function block(/** @type {Node} */ b, /** @type {string[][]} */ outer) {
      const scopes = [...outer, []];
      for (const s of kids(b)) {
        if (s.type === "case_statement") {
          const v = field(s, "value")?.id;
          for (const x of kids(s)) if (x.id !== v) item(x, scopes);
        } else item(s, scopes);
      }
    }
    function item(/** @type {Node} */ s, /** @type {string[][]} */ scopes) {
      if (s.type === "compound_statement") return block(s, scopes);
      if (!HOOKED.has(s.type)) return;
      const skip = s.type === "declaration" && definesOnly(s);
      if (!skip) insert(s.startIndex, `${hook(s, scopes)} `);
      statement(s, scopes);
      if (s.type === "declaration") scopes.at(-1)?.push(...localNames(s));
    }
    /** what is inside a statement: its bodies, and a returned value */
    function statement(/** @type {Node} */ s, /** @type {string[][]} */ scopes) {
      switch (s.type) {
        case "return_statement": {
          const v = kids(s)[0];
          if (v && !info.isVoid) {
            if (v.type === "identifier")
              insert(s.startIndex, `vz::ret(${line(s)}, ${v.text}); `); // (the return itself stays as written)
            else if (v.type === "initializer_list") {
              if (info.ret) {
                insert(v.startIndex, `vz::R<${info.ret}>(${line(s)}, `);
                insert(v.endIndex, ")");
              }
            } else if (info.forward) {
              insert(v.startIndex, `vz::R2(${line(s)}, (`);
              insert(v.endIndex, "))");
            }
          }
          break;
        }
        case "if_statement":
          ifChain(s, scopes);
          break;
        case "for_statement": {
          const init = field(s, "initializer");
          bodyOf(field(s, "body"), [...scopes, init?.type === "declaration" ? localNames(init) : []], true);
          break;
        }
        case "for_range_loop":
          bodyOf(field(s, "body"), [...scopes, declNames(field(s, "declarator"))], true);
          break;
        case "while_statement":
          bodyOf(field(s, "body"), [...scopes, clauseNames(field(s, "condition"))], true);
          break;
        case "do_statement":
          bodyOf(field(s, "body"), scopes, true);
          break;
        case "switch_statement": {
          const b = field(s, "body");
          if (b?.type === "compound_statement") block(b, scopes);
          break;
        }
      }
    }
    function ifChain(/** @type {Node} */ s, /** @type {string[][]} */ scopes) {
      const inner = [...scopes, clauseNames(field(s, "condition"))];
      bodyOf(field(s, "consequence"), inner);
      const alt = field(s, "alternative");
      const e = alt && kids(alt)[0];
      if (!e) return;
      if (e.type === "if_statement")
        ifChain(e, scopes); // (an else-if is not a new statement: its test is part of the chain)
      else bodyOf(e, scopes);
    }

    const params = info.params;
    insert(body.startIndex + 1, `VZ_F(${[JSON.stringify(info.name), line(fn), ...params].join(", ")}); `);
    block(body, [params]);
  }

  // how a value of each class is shown: its name and fields
  for (const cls of described) {
    const semi = code.slice(cls.end).match(/^\s*;/);
    if (!semi) continue; // (`struct P {...} p;`: not described)
    insert(cls.body.startIndex + 1, `template <class V> friend void vz_visit(const ${cls.name} &, V &); `);
    const shown = cls.fields.map((f) => ` v(${JSON.stringify(f)}, n.${f});`).join("");
    insert(
      cls.end + semi[0].length,
      ` template <class V> void vz_visit(const ${cls.name} &n, V &v) { v.cls(${JSON.stringify(cls.name)});${shown} }`,
    );
  }

  // apply them in order (the sort is stable: two insertions at the same place keep the order they were made in)
  let out = "",
    at = 0;
  for (const e of edits.map((x, i) => ({ ...x, i })).sort((a, b) => a.at - b.at || a.i - b.i)) {
    out += code.slice(at, e.at) + e.text;
    at = e.at;
  }
  return out + code.slice(at);
}

/** Does the code define `main`? @param {Node} root */
export const hasMain = (root) => survey(root).fns.some((f) => f.info.name === "main" && !f.cls);

// ---------------------------------------------------------------- ListNode and TreeNode
// LeetCode gives ListNode and TreeNode in a comment, which a pasted solution usually leaves out: code that uses one without defining it
// gets the usual definition (in front of the first line: no line moves), and linked({1, 2, 3}) / tree({3, 9, 20, null, null, 15, 7}) to build one.
const NODES = {
  ListNode: {
    decl: 'struct ListNode { int val; ListNode *next; ListNode() : val(0), next(nullptr) {} ListNode(int x) : val(x), next(nullptr) {} ListNode(int x, ListNode *next) : val(x), next(next) {} }; template <class V> void vz_visit(const ListNode &n, V &v) { v.cls("ListNode"); v("val", n.val); v("next", n.next); } ',
    helper:
      "inline ListNode *linked(std::initializer_list<int> xs) { ListNode *head = nullptr, **at = &head; for (int x : xs) { *at = new ListNode(x); at = &(*at)->next; } return head; }",
  },
  TreeNode: {
    decl: 'struct TreeNode { int val; TreeNode *left; TreeNode *right; TreeNode() : val(0), left(nullptr), right(nullptr) {} TreeNode(int x) : val(x), left(nullptr), right(nullptr) {} TreeNode(int x, TreeNode *left, TreeNode *right) : val(x), left(left), right(right) {} }; template <class V> void vz_visit(const TreeNode &n, V &v) { v.cls("TreeNode"); v("val", n.val); v("left", n.left); v("right", n.right); } ',
    helper:
      "constexpr int null = INT_MIN; inline TreeNode *tree(std::initializer_list<int> xs) { std::vector<int> v(xs); if (v.empty() || v[0] == null) return nullptr; TreeNode *root = new TreeNode(v[0]); std::queue<TreeNode *> q; q.push(root); for (size_t i = 1; i < v.size() && !q.empty();) { TreeNode *n = q.front(); q.pop(); if (i < v.size() && v[i] != null) { n->left = new TreeNode(v[i]); q.push(n->left); } i++; if (i < v.size() && v[i] != null) { n->right = new TreeNode(v[i]); q.push(n->right); } i++; } return root; }",
  },
};
/** Which of them the code uses without defining. @param {Node} root @returns {{ prefix: string, helpers: string, added: string[] }} */
export function nodeTypes(root) {
  const used = new Set(root.descendantsOfType("type_identifier").map((n) => n.text));
  const { classes } = survey(root);
  const added = /** @type {(keyof typeof NODES)[]} */ Object.keys(NODES).filter((n) => used.has(n) && !classes.has(n));
  return { prefix: added.map((n) => NODES[n].decl).join(""), helpers: added.map((n) => NODES[n].helper).join("\n"), added };
}

// ---------------------------------------------------------------- the code as a tree of statements
/** @param {Node} root @returns {Item[]} */
export function outline(root) {
  const item = (
    /** @type {string} */ t,
    /** @type {Node} */ n,
    /** @type {Item[]} */ c = [],
    /** @type {number} */ e = n.endPosition.row + 1,
  ) => ({ t, l: line(n), e, c });
  const block = (/** @type {Node | null} */ b) => (!b ? [] : b.type === "compound_statement" ? kids(b).flatMap(node) : node(b));
  /** @returns {Item[]} */
  function node(/** @type {Node} */ s) {
    switch (s.type) {
      case "function_definition":
        return field(s, "body")
          ? [item(s.parent?.type === "field_declaration_list" ? "method" : "function", s, block(field(s, "body")))]
          : [];
      case "class_specifier":
      case "struct_specifier": {
        const body = field(s, "body");
        return body ? [item("class", s, kids(body).flatMap(node))] : [];
      }
      case "namespace_definition":
      case "linkage_specification":
      case "template_declaration":
        return kids(s).flatMap((c) => (c.type === "declaration_list" ? kids(c).flatMap(node) : node(c)));
      case "declaration":
        return definesOnly(s) ? [] : [item("decl", s)];
      case "expression_statement":
        return [item("expr", s)];
      case "if_statement": {
        /** @type {Item[]} */ const out = [
          item("if", s, block(field(s, "consequence")), (field(s, "consequence") ?? s).endPosition.row + 1),
        ];
        const alt = field(s, "alternative");
        const e = alt && kids(alt)[0];
        if (e?.type === "if_statement") {
          const [first, ...rest] = node(e);
          out.push({ ...first, t: "else if", l: line(alt) }, ...rest);
        } else if (e) out.push({ t: "else", l: line(alt), e: alt.endPosition.row + 1, c: block(e) });
        return out;
      }
      case "for_statement":
      case "for_range_loop":
        return [item("for", s, block(field(s, "body")))];
      case "while_statement":
        return [item("while", s, block(field(s, "body")))];
      case "do_statement":
        return [item("do", s, block(field(s, "body")))];
      case "switch_statement": {
        const b = field(s, "body");
        return [
          item(
            "switch",
            s,
            b
              ? kids(b)
                  .filter((c) => c.type === "case_statement")
                  .map((c) =>
                    item(
                      field(c, "value") ? "case" : "default",
                      c,
                      kids(c)
                        .filter((x) => x.id !== field(c, "value")?.id)
                        .flatMap(node),
                    ),
                  )
              : [],
          ),
        ];
      }
      case "compound_statement":
        return kids(s).flatMap(node);
      case "return_statement":
      case "break_statement":
      case "continue_statement":
        return [item(s.type.replace(/_statement$/, ""), s)];
      default:
        return [];
    }
  }
  return kids(root).flatMap(node);
}

// ---------------------------------------------------------------- which variables index which containers
/** The per-function record the panel reads (the same shape tracer.js and tracer.py write); what C++ fills in: `idx` (a[i], for (i < a.size())),
 * `keys` (m[k], m.count(k)), `grid` (g[i][j]), and by declared type the stacks, queues and heaps. @param {Node} root */
/** Two functions with one name (overloads): what either one indexes. */
function mergeRecords(a: Pointers, b: Pointers): Pointers {
  const union = (x: Record<string, string[]>, y: Record<string, string[]>) =>
    Object.fromEntries(
      [...new Set([...Object.keys(x), ...Object.keys(y)])].map((k) => [k, [...new Set([...(x[k] ?? []), ...(y[k] ?? [])])].sort()]),
    );
  const grid = { ...a.grid };
  for (const [k, [r, c]] of Object.entries(b.grid))
    grid[k] = [[...new Set([...(grid[k]?.[0] ?? []), ...r])].sort(), [...new Set([...(grid[k]?.[1] ?? []), ...c])].sort()];
  return { ...a, idx: union(a.idx, b.idx), keys: union(a.keys, b.keys), grid };
}
export function analyse(root: Node): Record<string, Pointers> {
  const { fns } = survey(root);
  const kinds: Record<string, Set<string>> = { stack: new Set(), queue: new Set(), heap: new Set() };
  /** @param {Node} n */
  (function types(n) {
    if ((n.type === "declaration" || n.type === "field_declaration" || n.type === "parameter_declaration") && field(n, "type")) {
      const t = field(n, "type")?.text ?? "";
      const k = /(^|::)stack</.test(t)
        ? "stack"
        : /(^|::)(queue|deque)</.test(t)
          ? "queue"
          : /(^|::)priority_queue</.test(t)
            ? "heap"
            : null;
      if (k) for (const name of n.type === "declaration" ? localNames(n) : namesOf(n)) kinds[k].add(name);
    }
    for (const c of n.namedChildren) types(c);
  })(root);

  /** @type {Record<string, Pointers>} */ const out = {};
  // A function the code calls (a helper, a recursion) gets other values in each call, and so does a design problem's method (the input
  // calls it again and again), so none of their names counts as fixed. The one the input calls once keeps a size it's given (k).
  const called = new Set<string>();
  (function calls(n: Node) {
    if (n.type === "call_expression") {
      const f = field(n, "function");
      const nm = f?.type === "field_expression" ? field(f, "field") : f?.type === "qualified_identifier" ? field(f, "name") : f;
      if (nm) called.add(nm.text);
    }
    if (n.type === "identifier" && n.parent?.type !== "function_declarator") called.add(n.text); // (passed along: a comparator)
    n.namedChildren.forEach(calls);
  })(root);
  for (const { fn, info, cls } of fns) {
    const fnBody = field(fn, "body");
    if (!fnBody) continue;
    const [bound, moving] = movement(fnBody, info.params);
    const varies = called.has(info.name) || (!!cls && cls.name !== "Solution") || (!!info.owner && info.owner !== "Solution");
    /** Whether x keeps one value through the call: a size or an offset, not a place, even as part of an index (nums[i + 1 - k]). Only
     * the function's own names: a field or a global may change between calls. */
    const fixed = (x: string) => !varies && bound.has(x) && !moving.has(x);
    /** @type {Record<string, Set<string>>} */ const idx = {},
      keys = {},
      derived: Record<string, Set<string>> = {};
    /** @type {Record<string, [Set<string>, Set<string>]>} */ const grid = {};
    const add = (/** @type {Record<string, Set<string>>} */ m, /** @type {string} */ k, /** @type {string} */ v) =>
      (m[k] ||= new Set()).add(v);
    const base = (/** @type {Node | null} */ n) =>
      n?.type === "identifier"
        ? n.text
        : n?.type === "field_expression" && field(n, "argument")?.text === "this"
          ? field(n, "field")?.text
          : null;
    const idents = (/** @type {Node} */ n) => (n.type === "identifier" ? [n.text] : n.namedChildren.flatMap(idents));
    const sizeOf = (/** @type {Node | null} */ c) => {
      const f = c?.type === "call_expression" ? field(c, "function") : null;
      return f?.type === "field_expression" && /^(size|length)$/.test(field(f, "field")?.text ?? "") ? base(field(f, "argument")) : null;
    };
    (function walk(/** @type {Node} */ n) {
      if (n.type === "lambda_expression") return;
      if (n.type === "subscript_expression") {
        const arg = field(n, "argument"),
          ix = kids(field(n, "indices") ?? n)[0];
        if (arg?.type === "subscript_expression" && base(field(arg, "argument"))) {
          const g = (grid[/** @type {string} */ base(field(arg, "argument"))] ||= [new Set(), new Set()]);
          const r = kids(field(arg, "indices") ?? arg)[0];
          if (r?.type === "identifier") g[0].add(r.text);
          if (ix?.type === "identifier") g[1].add(ix.text);
        } else if (base(arg) && ix && ix.type !== "number_literal") {
          // nums[i]: i is a place; nums[(lo + hi) / 2]: lo and hi are; nums[i + 1 - k]: i is, k (a size, fixed) isn't
          const exact = ix.type === "identifier",
            mid = midpoint(ix);
          idx[/** @type {string} */ base(arg)] ||= new Set();
          for (const v of idents(ix)) if (exact || mid || !fixed(v)) add(idx, /** @type {string} */ base(arg), v);
          if (ix.type === "identifier") add(keys, /** @type {string} */ base(arg), ix.text);
        }
      }
      if (n.type === "call_expression") {
        const f = field(n, "function");
        if (
          f?.type === "field_expression" &&
          base(field(f, "argument")) &&
          /^(count|find|at|erase|contains)$/.test(field(f, "field")?.text ?? "")
        ) {
          const a = kids(field(n, "arguments") ?? n)[0];
          if (a?.type === "identifier") add(keys, /** @type {string} */ base(field(f, "argument")), a.text);
        }
      }
      // for (int i = 0; i < a.size(); i++): i walks over a
      if (n.type === "for_statement") {
        const init = field(n, "initializer");
        const vars = init?.type === "declaration" ? namesOf(init) : [];
        const lens = [init, field(n, "condition")].flatMap(function find(/** @type {Node | null} */ x) {
          return !x ? [] : [sizeOf(x)].concat(x.namedChildren.flatMap(find));
        });
        for (const l of lens) if (l) for (const v of vars) add(idx, l, v);
      }
      // a midpoint, int mid = lo + (hi - lo) / 2: its ends are places too (not pivot = nums[(lo + hi) / 2], an item)
      const set =
        n.type === "init_declarator"
          ? [declNames(n), field(n, "value")]
          : n.type === "assignment_expression" && field(n, "operator")?.text === "=" && field(n, "left")?.type === "identifier"
            ? [[/** @type {Node} */ field(n, "left").text], field(n, "right")]
            : null;
      const reads = (x: Node | null): boolean => !!x && (x.type === "subscript_expression" || x.namedChildren.some(reads));
      if (set && set[1] && midpoint(set[1] as Node) && !reads(set[1] as Node))
        for (const v of set[0] as string[]) for (const y of idents(set[1] as Node)) if (y !== v) add(derived, v, y);
      // int n = a.size(); n = a.size(): n is the length of a, its end. Not a count that starts there and then goes its own way (live =
      // h.size(), then live++): that one isn't a place in a
      if (n.type === "init_declarator" && sizeOf(field(n, "value")))
        for (const v of declNames(n)) if (!moving.has(v)) add(idx, /** @type {string} */ sizeOf(field(n, "value")), v);
      if (
        n.type === "assignment_expression" &&
        field(n, "left")?.type === "identifier" &&
        sizeOf(field(n, "right")) &&
        !moving.has(/** @type {Node} */ field(n, "left").text)
      )
        add(idx, /** @type {string} */ sizeOf(field(n, "right")), /** @type {Node} */ field(n, "left").text);
      for (const c of n.namedChildren) walk(c);
    })(fnBody);
    for (const v of Object.values(idx as Record<string, Set<string>>)) for (const x of [...v]) derived[x]?.forEach((y) => v.add(y));
    const sorted = (m: Record<string, Set<string>>) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, [...v].sort()]));
    const rec: Pointers = {
      idx: sorted(idx),
      keys: sorted(keys),
      grid: Object.fromEntries(Object.entries<[Set<string>, Set<string>]>(grid).map(([k, [r, c]]) => [k, [[...r].sort(), [...c].sort()]])),
      probes: [],
      bits: [],
      heaps: [...kinds.heap].sort(),
      acc: [],
      iters: {},
      holds: {},
      stacks: [...kinds.stack].sort(),
      queues: [...kinds.queue].sort(),
      inplace: [],
      swaps: [],
    };
    const before = out[info.name];
    out[info.name] = before ? mergeRecords(before, rec) : rec;
  }
  return out;
}

// ---------------------------------------------------------------- the input box: the body of main
/** The input is C++ statements, run in a generated main; if the last is an expression, its value is the result (the call being traced):
 *   vector<int> nums = {2, 7, 11, 15};  Solution().twoSum(nums, 9)
 * @param {import("./vendor/tree-sitter/web-tree-sitter.js").Parser} parser @param {string} driver @returns {{ main?: string, error?: string }} */
export function driverMain(parser, driver) {
  let body = driver.trim();
  if (!body) return { main: "int main() {}\n" };
  if (!/[;}]$/.test(body)) body += ";"; // (the last call may be written without its semicolon)
  const head = "int __vz_input() {\n";
  const src = `${head}${body}\n}`;
  const tree = parser.parse(src);
  if (!tree || tree.rootNode.hasError) {
    tree?.delete();
    return { error: "The input isn't valid C++ (it is the body of main: statements, the last one the call to run)." };
  }
  try {
    const stmts = kids(/** @type {Node} */ field(/** @type {Node} */ kids(tree.rootNode)[0], "body"));
    const last = stmts.at(-1);
    if (last?.type === "expression_statement" && kids(last)[0]) {
      const e = /** @type {Node} */ kids(last)[0];
      body = `${src.slice(head.length, e.startIndex)}vz::result([&]() -> decltype(auto) { return (${e.text}); })${src.slice(e.endIndex, src.length - 2)}`;
    }
  } finally {
    tree.delete(); // (a tree lives in WebAssembly memory: it is freed by hand)
  }
  return { main: `int main() {\n${body}\n}\n` };
}

// ---------------------------------------------------------------- a call to start with
const BY_NAME: [RegExp, string][] = [
  [/^(target)$/, "9"],
  [/^(k|K)$/, "2"],
  [/^(n|N)$/, "5"],
  [/^(mod|MOD|M)$/, "1000000007"],
];
/** @param {string} type (without const / &) @param {string} name @param {string[]} builders the node types linked() / tree() build @returns {string | null} */
function defaultFor(type, name, builders) {
  const t = type
    .replace(/\s+/g, "")
    .replace(/^std::/, "")
    .replace(/std::/g, "");
  if (/^(int|long|longlong|short|unsigned|unsignedint|size_t|longlongint|uint32_t|int64_t|int32_t)$/.test(t))
    return BY_NAME.find(([re]) => re.test(name))?.[1] ?? "3";
  if (t === "bool") return "true";
  if (t === "char") return "'a'";
  if (/^(double|float)$/.test(t)) return "2.5";
  if (t === "string") return '"abcabcbb"';
  if (/^vector<(int|longlong|long|int64_t|size_t)>$/.test(t)) return "{5, 2, 8, 1, 9, 3}";
  if (t === "vector<string>") return '{"eat", "tea", "tan", "ate", "nat", "bat"}';
  if (t === "vector<char>") return "{'a', 'b', 'c'}";
  if (t === "vector<bool>") return "{true, false, true}";
  if (/^vector<vector<(int|longlong)>>$/.test(t)) return "{{1, 1, 0}, {1, 0, 0}, {0, 0, 1}}";
  if (t === "vector<vector<char>>") return "{{'1', '1', '0'}, {'1', '0', '0'}, {'0', '0', '1'}}";
  if (t === "ListNode*" && builders.includes("ListNode")) return "linked({1, 2, 3, 4, 5})";
  if (t === "TreeNode*" && builders.includes("TreeNode")) return "tree({4, 2, 6, 1, 3, 5, 7})";
  return null;
}
/** A call for code that only defines things (no main): the first method of a `Solution` class, else the last function, with each parameter
 * declared from its type. null (with why) when a parameter's type has no starting value.
 * @param {Node} root @returns {{ driver?: string, guessed?: string[], why?: string }} */
export function suggest(root) {
  const { fns } = survey(root);
  const callable = fns.filter((f) => f.info.name !== "main" && f.info.hasType);
  const sol = callable.filter((f) => f.cls?.name === "Solution");
  const pick = sol[0] ?? (callable.filter((f) => !f.cls).at(-1) || callable.find((f) => f.cls));
  if (!pick) return { why: "There is no function to call." };
  const declared = kids(/** @type {Node} */ pick.info.paramList).filter(
    (p) => p.type === "parameter_declaration" || p.type === "optional_parameter_declaration",
  );
  const lines = [],
    args = [];
  for (const p of declared) {
    const name = namesOf(p)[0] ?? `arg${args.length}`;
    const ty = (field(p, "type")?.text ?? "") + (p.text.includes("*") ? "*" : "");
    const init = defaultFor(ty, name, nodeTypes(root).added);
    if (init === null)
      return { why: `The input for ${pick.info.name} needs a value of type ${ty || "?"}: write the call in the input box.` };
    lines.push(`${ty} ${name} = ${init};`);
    args.push(name);
  }
  const call = `${pick.cls ? (pick.cls.name === "Solution" ? "Solution()" : `${pick.cls.name}()`) + "." : ""}${pick.info.name}(${args.join(", ")})`;
  return { driver: [...lines, call].join("\n"), guessed: [pick.info.name] };
}
