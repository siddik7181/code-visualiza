// Runs C++ for the visualizer, in the format tracer.py and tracer.js write, so the panel draws all three the same way.
//
// The code is rewritten to report its steps (cpp-instrument.js; vz.hpp is what the rewrite calls), compiled by real Clang, and run as a
// WebAssembly program. Clang is vendor/clang (Clang built for WebAssembly: `npm run vendor:clang`), loaded on the first C++ run only.
// What the program writes to stderr is the trace (JSON lines); what it writes to stdout is its output. Nothing here guesses a type or an
// integer's width: the compiler did both.
//
// Limits: a run stops after 1500 steps (vz.hpp), exceptions are off (`throw` / `try` don't compile), no input (`cin` reads nothing), the
// standard library is libc++ for WASI. The first run loads the compiler (~100 MB from the extension's own files, no network).
import { loadParser, instrument, hasMain, outline, analyse, driverMain, suggest, nodeTypes } from "./cpp-instrument.js";

const MAX_OBJECTS = 150;
const STR_MAX = 80;

// Where the files come from: the browser's fetch / import by default; the tests give Node's.
const host = {
  bytes: async (/** @type {string} */ rel) => new Uint8Array(await (await fetch(new URL(rel, import.meta.url))).arrayBuffer()),
  text: async (/** @type {string} */ rel) => (await fetch(new URL(rel, import.meta.url))).text(),
  clang: () => import("./vendor/clang/bundle.js"),
};
/** @param {Partial<typeof host>} h */
export const setHost = (h) => Object.assign(host, h);

// GCC's <bits/stdc++.h> doesn't exist in libc++: the same name, with the standard headers a solution uses (not <chrono>, <random>, <regex>:
// they cost compile time, ~0.25 s the first two, and a solution rarely has them; `#include` them to use them)
export const STDCPP = [
  "algorithm",
  "array",
  "bit",
  "bitset",
  "cassert",
  "cctype",
  "cfloat",
  "climits",
  "cmath",
  "complex",
  "cstdint",
  "cstdio",
  "cstdlib",
  "cstring",
  "ctime",
  "deque",
  "functional",
  "iomanip",
  "iostream",
  "iterator",
  "limits",
  "list",
  "map",
  "memory",
  "numbers",
  "numeric",
  "optional",
  "queue",
  "ranges",
  "set",
  "sstream",
  "stack",
  "string",
  "string_view",
  "tuple",
  "unordered_map",
  "unordered_set",
  "utility",
  "vector",
]
  .map((h) => `#include <${h}>`)
  .join("\n");
// LeetCode's environment: every standard header and `using namespace std`, in front of the code (a header, so no line moves)
const LEETCODE = "#include <bits/stdc++.h>\nusing namespace std;\n";
// -w: warnings aren't the point here; -fno-exceptions: this C++ runtime for WASI has none (libc++'s own `throw`s become aborts)
const FLAGS = [
  "clang++",
  "-std=gnu++20",
  "-O0",
  "-w",
  "-fno-exceptions",
  "-Wl,-z,stack-size=4194304",
  "-I.",
  "-include",
  "lc.hpp",
  "-include",
  "vz.hpp",
];

let vz = null;
/** Runs Clang over `source` (with vz.hpp): the program it built, if any, and what it said on stderr. A failed compile makes Clang's wrapper
 * throw; what it said is in `diag` all the same. */
async function clang(/** @type {string} */ source, /** @type {string[]} */ args) {
  /** @type {typeof import("./vendor/clang/bundle.js")} */ let tools;
  try {
    tools = await host.clang();
  } catch {
    throw new Error("The C++ compiler isn't in this build: run `npm run vendor:clang` (it is ~100 MB, so it isn't in git), then reload.");
  }
  const { runClang } = tools;
  vz ||= await host.text("./vz.hpp");
  const decoder = new TextDecoder();
  let diag = "";
  const stderr = (/** @type {Uint8Array | null} */ b) => void (b && (diag += decoder.decode(b, { stream: true })));
  try {
    const out = await runClang(
      [...FLAGS, ...args],
      { "vz.hpp": vz, "lc.hpp": LEETCODE, "a.cpp": source, bits: { "stdc++.h": STDCPP } },
      { stderr },
    );
    return { prog: out?.prog instanceof Uint8Array ? out.prog : null, diag };
  } catch (e) {
    return { prog: null, diag: diag || String(/** @type {Error} */ (e)?.message || e) };
  }
}
/** Compiles `source`: a program, or the compiler's complaint. @returns {Promise<{ wasm: Uint8Array } | { diag: string }>} */
async function compile(/** @type {string} */ source) {
  const { prog, diag } = await clang(source, ["a.cpp", "-o", "prog"]);
  return prog ? { wasm: prog } : { diag: diag || "The compiler gave no program." };
}
/** Clang's complaints about `source` ("" when it is fine), without building a program. */
const check = async (/** @type {string} */ source) => (await clang(source, ["-fsyntax-only", "a.cpp"])).diag;

/** The first error in Clang's words, as one line: "line 10: expected ';' at end of declaration". @param {string} diag @param {number} codeLines */
function complaint(diag, codeLines) {
  const m = /^(a\.cpp|\S+?):(\d+):\d+: (?:fatal )?error: (.*)$/m.exec(diag);
  if (!m) return diag.trim().split("\n")[0].slice(0, 300) || "The code didn't compile.";
  const [, file, l, msg] = m;
  const where = file !== "a.cpp" ? `in ${file}` : Number(l) > codeLines ? "the input" : `line ${l}`;
  const hint = /exceptions disabled/.test(msg) ? " (exceptions aren't supported: leave out try / catch / throw)" : "";
  return `${where}: ${msg}${hint}`.slice(0, 400);
}

// ---------------------------------------------------------------- running the program
/** Runs a WASI program; what it wrote, in order (fd 1 = its output, 2 = the trace), and how it ended. A host function for each import the
 * program has (the few that matter, and "not supported" for the rest, so a program that links anything still runs).
 * @param {Uint8Array} wasm @returns {Promise<{ log: { fd: number, bytes: Uint8Array }[], trap: string | null }>} */
async function runWasm(wasm) {
  const ctx = { mem: /** @type {WebAssembly.Memory} */ (/** @type {unknown} */ (null)) }; // (the program's memory: known once it is instantiated, read by the host functions below)
  /** @type {{ fd: number, bytes: Uint8Array }[]} */ const log = [];
  const view = () => new DataView(ctx.mem.buffer);
  /** @type {Record<string, (...a: any[]) => number>} */
  const wasi = {
    fd_write(fd, iovs, n, pw) {
      const dv = view();
      let total = 0;
      for (let i = 0; i < n; i++) {
        const p = dv.getUint32(iovs + i * 8, true),
          l = dv.getUint32(iovs + i * 8 + 4, true);
        log.push({ fd, bytes: new Uint8Array(ctx.mem.buffer.slice(p, p + l)) });
        total += l;
      }
      dv.setUint32(pw, total, true);
      return 0;
    },
    fd_read: (_fd, _iovs, _n, pr) => (view().setUint32(pr, 0, true), 0), // end of input
    fd_close: () => 0,
    fd_seek: () => 70, // ESPIPE: not seekable
    fd_fdstat_get(fd, p) {
      if (fd > 2) return 8; // EBADF
      const dv = view();
      dv.setUint8(p, 2); // a character device (a terminal)
      dv.setBigUint64(p + 8, 0xffffffffffffffffn, true);
      dv.setBigUint64(p + 16, 0xffffffffffffffffn, true);
      return 0;
    },
    fd_prestat_get: () => 8,
    environ_sizes_get: (pc, ps) => (view().setUint32(pc, 0, true), view().setUint32(ps, 0, true), 0),
    args_sizes_get: (pc, ps) => (view().setUint32(pc, 0, true), view().setUint32(ps, 0, true), 0),
    environ_get: () => 0,
    args_get: () => 0,
    clock_time_get: (_id, _prec, p) => (view().setBigUint64(p, BigInt(Date.now()) * 1000000n, true), 0),
    random_get(p, n) {
      for (let i = 0; i < n; i++) view().setUint8(p + i, Math.floor(Math.random() * 256));
      return 0;
    },
    proc_exit(code) {
      throw { exit: code };
    },
  };
  const module = await WebAssembly.compile(/** @type {BufferSource} */ (wasm));
  /** @type {Record<string, Record<string, unknown>>} */ const imports = Object.create(null); // (the program names its imports: "__proto__", "then", "constructor")
  for (const i of WebAssembly.Module.imports(module))
    (imports[i.module] ||= Object.create(null))[i.name] =
      i.kind === "function" ? (Object.hasOwn(wasi, i.name) ? wasi[i.name] : () => 52) : undefined; // 52: ENOSYS
  const instance = await WebAssembly.instantiate(module, /** @type {WebAssembly.Imports} */ (imports));
  ctx.mem = /** @type {WebAssembly.Memory} */ (instance.exports.memory);
  try {
    /** @type {() => void} */ (instance.exports._start)();
  } catch (e) {
    if (e && typeof e === "object" && "exit" in e) return { log, trap: null };
    const msg = String(/** @type {Error} */ (e)?.message || e);
    return {
      log,
      trap: /unreachable/.test(msg)
        ? "The program aborted (abort(), a failed assert, or an out-of-range call)"
        : /divide by zero/.test(msg)
          ? "Division by zero"
          : /out of bounds/.test(msg)
            ? "Memory access out of bounds (a bad pointer, or an index far outside an array)"
            : /call stack/i.test(msg)
              ? "Stack overflow (the recursion is too deep)"
              : msg.slice(0, 200),
    };
  }
  return { log, trap: null };
}

// ---------------------------------------------------------------- the trace, as the panel's steps
/** @param {{ fd: number, bytes: Uint8Array }[]} log @param {string | null} trap */
function toSteps(log, trap) {
  /** @type {any[]} */ const steps = [];
  /** @type {{ steps: any[], error: string | null, truncated: boolean, result: unknown, out: string, conds: unknown[] }} */
  const result = { steps, error: trap, truncated: false, result: null, out: "", conds: [] };
  /** @type {{ fn: string, id: number, line: number, vars: [string, any][] }[]} */ const stack = [];
  const ids = new Map(); // an object's address -> its id in the panel
  const latest = new Map(); // an object's address -> the newest content seen for it
  let fid = 0,
    out = "",
    shown = 0;
  const idOf = (/** @type {string} */ key) => ids.get(key) ?? (ids.set(key, ids.size + 1), ids.size);

  /** remembers each object with an address in a step's variables and heap as the newest content for that address */
  const noteAll = (/** @type {any} */ e) =>
    [...Object.values(e.vars || {}), ...Object.values(e.heap || {}), ...(e.v === undefined ? [] : [e.v])].forEach(note);
  function note(/** @type {any} */ v) {
    if (!v || typeof v !== "object") return;
    if ("@" in v) latest.set(v["@"], v);
    for (const x of v.l || v.s || v.stack || v.queue || v.heap || v.pair || []) note(x);
    for (const kv of v.m || []) kv.forEach(note);
    for (const x of Object.values(v.f || {})) note(x);
  }
  /** one value as the panel stores it: a number, text, null, or {r: id} for an object (which goes to `heap`) */
  function enc(/** @type {any} */ v, /** @type {Record<string, unknown>} */ heap, /** @type {string} */ path, depth = 0) {
    if (v === null || typeof v === "boolean" || typeof v === "number") return v;
    if (typeof v === "string") return v.length <= STR_MAX ? v : `${v.slice(0, STR_MAX)}…`;
    if ("x" in v) return v;
    if ("p" in v) return { x: `→ ${v.p}` }; // an address that wasn't followed (a stack object, dangling, uninitialized)
    const raw = "r" in v ? latest.get(v.r) : v;
    if (!raw) return { x: "…" };
    const key = "@" in raw ? raw["@"] : `${path}`; // (a pair, or anything without an address, is told by where it is)
    const r = idOf(key);
    const cur = "@" in raw ? (latest.get(raw["@"]) ?? raw) : raw;
    if (!(r in heap) && Object.keys(heap).length < MAX_OBJECTS && depth < 12) {
      heap[r] = null; // reserve first: handles cycles
      heap[r] = obj(cur, heap, path, depth + 1);
    }
    return { r };
  }
  function obj(/** @type {any} */ o, /** @type {Record<string, unknown>} */ heap, /** @type {string} */ path, /** @type {number} */ depth) {
    const e = (/** @type {any} */ x, /** @type {string} */ k) => enc(x, heap, `${path}/${k}`, depth);
    if (o.l || o.stack || o.queue || o.heap)
      return {
        t: "list",
        v: (o.l || o.stack || o.queue || o.heap).map((/** @type {any} */ x, /** @type {number} */ i) => e(x, String(i))),
        n: o.n,
      };
    if (o.s) return { t: "set", v: o.s.map((/** @type {any} */ x, /** @type {number} */ i) => e(x, String(i))), n: o.n };
    if (o.m)
      return {
        t: "dict",
        cls: "",
        kv: o.m.map((/** @type {any[]} */ [k, x], /** @type {number} */ i) => [e(k, `k${i}`), e(x, `v${i}`)]),
        n: o.n,
      };
    if (o.pair) return { t: "tuple", v: o.pair.map((/** @type {any} */ x, /** @type {number} */ i) => e(x, String(i))), n: 2 };
    return { t: "obj", cls: o.o, a: Object.entries(o.f || {}).map(([k, x]) => [k, e(x, k)]) };
  }

  function snap(
    /** @type {string} */ ev,
    /** @type {number} */ line,
    /** @type {(heap: Record<string, unknown>) => object} */ extra = () => ({}),
  ) {
    /** @type {Record<string, unknown>} */ const heap = {};
    const frames = stack.map((f) => ({
      fn: f.fn,
      id: f.id,
      line: f.line,
      loc: f.vars.map(([name, v]) => [name, enc(v, heap, `${f.id}:${name}`)]),
    }));
    /** @type {Record<string, unknown>} */ const s = { ev, line, stack: frames, heap, ...extra(heap) };
    if (out.length !== shown) {
      s.out = out.slice(-2000);
      shown = out.length;
    }
    steps.push(s);
  }

  /** a line of stderr: a trace line (it has \001 in it: the program's own stderr may come before it on the line) or the program's output */
  function trace(/** @type {string} */ line) {
    const at = line.indexOf("\x01");
    if (at < 0) return void (out += `${line}\n`);
    out += line.slice(0, at);
    try {
      event(JSON.parse(line.slice(at + 1)));
    } catch {
      out += `${line.slice(at + 1)}\n`; // (not ours after all)
    }
  }
  /** one trace event */
  function event(/** @type {any} */ e) {
    const top = stack.at(-1);
    switch (e.k) {
      case "E": {
        noteAll(e);
        stack.push({ fn: e.fn, id: ++fid, line: e.line, vars: Object.entries(e.vars) });
        snap("call", e.line, () => ({ params: Object.keys(e.vars) }));
        break;
      }
      case "S": {
        noteAll(e);
        if (top) {
          top.line = e.line;
          top.vars = Object.entries(e.vars);
          snap("line", e.line);
        }
        break;
      }
      case "R": {
        if (!top) break;
        noteAll(e);
        top.line = e.line;
        snap("return", e.line, (heap) => ({ ret: e.void ? { x: "void" } : enc(e.v, heap, "ret") }));
        break;
      }
      case "L":
        stack.pop();
        break;
      case "V": {
        noteAll(e);
        const heap = {};
        result.result = { v: enc(e.v, heap, "result"), heap };
        break;
      }
      case "cut":
        result.truncated = true;
        break;
    }
  }

  // the two streams were written in order (vz.hpp flushes the program's output before each event), so each event knows the output so far
  let pending = "";
  const decoders = [new TextDecoder(), new TextDecoder(), new TextDecoder()];
  for (const { fd, bytes } of log) {
    const text = (decoders[fd] || decoders[0]).decode(bytes, { stream: true });
    if (fd === 1) out += text;
    else if (fd === 2) {
      pending += text;
      for (let i; (i = pending.indexOf("\n")) >= 0;) {
        trace(pending.slice(0, i));
        pending = pending.slice(i + 1);
      }
    }
  }
  if (pending) out += pending; // (the program's last words, with no end of line)
  if (trap && stack.length) snap("exception", /** @type {{ line: number }} */ (stack.at(-1)).line, () => ({ exc: trap }));
  result.out = out.slice(-4000);
  return result;
}

// ---------------------------------------------------------------- the entry point (the same as tracer.js's run)
/** What a run gives the panel (the record tracer.js and tracer.py give too). `error` is the whole result when nothing ran.
 * @typedef {{ steps: any[], error: string | null, truncated: boolean, result: any, out: string, conds: unknown[], pointers: Record<string, any>, outline: unknown[], driver: string, guessed: string[], script: boolean, lang: string }} Traced */
/** @param {Partial<Traced>} over @returns {Traced} */
const traced = (over) => ({
  steps: [],
  error: null,
  truncated: false,
  result: null,
  out: "",
  conds: [],
  pointers: {},
  outline: [],
  driver: "",
  guessed: [],
  script: false,
  lang: "cpp",
  ...over,
});

/** @param {string} code
 * @param {string} driver the statements of main (the last an expression: the call to trace); empty: run main, or a suggested call
 * @param {string} mode "trace", "suggest" (a call to start with) or "signature" (for LeetCode test cases: not for C++ yet)
 * @returns {Promise<Traced>} */
export async function run(code, driver = "", mode = "trace") {
  if (mode === "signature")
    return traced({
      error:
        "Test cases aren't supported for C++ yet: write the call in the input (vector<int> nums = {2, 7}; Solution().twoSum(nums, 9)).",
    });
  const parser = await loadParser(() => host.bytes("./vendor/tree-sitter/tree-sitter-cpp.wasm"));
  const tree = parser.parse(code);
  if (!tree) return traced({ error: "The code couldn't be read." });
  try {
    return await runTree(parser, tree.rootNode, code, driver, mode);
  } finally {
    tree.delete(); // (a tree lives in WebAssembly memory: it isn't garbage collected, so it is freed by hand)
  }
}

/** @param {import("./vendor/tree-sitter/web-tree-sitter.js").Parser} parser @param {import("./vendor/tree-sitter/web-tree-sitter.js").Node} root
 * @param {string} code @param {string} driver @param {string} mode @returns {Promise<Traced>} */
async function runTree(parser, root, code, driver, mode) {
  const lines = code.split("\n").length;
  if (mode === "suggest") {
    const s = suggest(root);
    return traced(s.why ? {} : { driver: s.driver, guessed: s.guessed });
  }

  // code the reader can't parse: Clang's message is better than ours, so let it say what is wrong
  if (root.hasError) {
    const diag = await check(code);
    return traced({ error: diag ? complaint(diag, lines) : "This C++ uses syntax the visualizer can't read yet.", driver });
  }
  const script = hasMain(root);
  let guessed = /** @type {string[]} */ ([]);
  if (script && driver.trim()) return traced({ error: "This code has its own main(): clear the input to run it as a script." });
  if (!script && !driver.trim()) {
    const s = suggest(root);
    if (s.why) return traced({ error: s.why });
    ({ driver, guessed } = /** @type {{ driver: string, guessed: string[] }} */ (s));
  }
  const d = script ? { main: "" } : driverMain(parser, driver);
  if (d.error) return traced({ error: d.error, driver, guessed });

  const { prefix, helpers } = nodeTypes(root);
  const whole = (/** @type {string} */ text) => `${prefix}${text}\n${helpers}\n${d.main}`;
  const c = await compile(whole(instrument(root, code)));
  if ("diag" in c) {
    // does it build as written? then it is the rewrite that doesn't, and Clang's words are about code the user didn't write
    const asWritten = await check(whole(code));
    const error = asWritten
      ? complaint(asWritten, lines)
      : `This builds, but the visualizer can't trace it yet (${complaint(c.diag, lines)}). Rewrite that part, or run it without the visualizer.`;
    return traced({ error, driver, guessed, script });
  }
  const { log, trap } = await runWasm(c.wasm);
  return traced({ ...toSteps(log, trap), pointers: analyse(root), outline: outline(root), driver, guessed, script });
}
