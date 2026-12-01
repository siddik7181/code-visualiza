// Gives the C++ modules what the browser gives them (fetch, import), from disk: the grammar, vz.hpp, and Clang from node_modules
// (@yowasp/clang, the same build `npm run vendor:clang` copies into the extension). Not a test: the .test.mjs files import it.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const EXT = fileURLToPath(new URL("../extension/", import.meta.url));
export const haveClang = existsSync(new URL("../node_modules/@yowasp/clang/gen/bundle.js", import.meta.url));

/** The C++ parser. */
export async function parser() {
  const { loadParser } = await import("../extension/cpp-instrument.js");
  return loadParser(() => readFile(`${EXT}vendor/tree-sitter/tree-sitter-cpp.wasm`));
}
/** tracer-cpp.js, reading its files from disk. */
export async function tracer() {
  const cpp = await import("../extension/tracer-cpp.js");
  cpp.setHost({
    bytes: (rel) => readFile(EXT + rel),
    text: (rel) => readFile(EXT + rel, "utf8"),
    clang: () => import("../node_modules/@yowasp/clang/gen/bundle.js"),
  });
  return cpp;
}

// Reading a result the way the panel does: values are numbers / text / null / {r: id} into the step's heap
export const locOf = (s, name, depth = -1) => s.stack.at(depth).loc.find(([n]) => n === name)?.[1];
export const val = (v, heap) => (v && typeof v === "object" && "r" in v ? plain(heap[v.r], heap) : v);
const plain = (o, heap) =>
  o.t === "list" || o.t === "set" || o.t === "tuple"
    ? o.v.map((x) => val(x, heap))
    : o.t === "dict"
      ? o.kv.map(([k, x]) => [val(k, heap), val(x, heap)])
      : Object.fromEntries(o.a.map(([k, x]) => [k, x && typeof x === "object" && "r" in x ? `#${x.r}` : x]));
export const chain = (heap, v, link = "next") => {
  const out = [];
  for (let o = v && heap[v.r]; o && out.length < 50;) {
    out.push(o.a.find(([k]) => k === "val")[1]);
    const n = o.a.find(([k]) => k === link)[1];
    o = n && heap[n.r];
  }
  return out;
};
export const lineStep = (r, line, nth = 0) => r.steps.filter((s) => s.ev === "line" && s.line === line)[nth];
export const calls = (r, fn) => r.steps.filter((s) => s.ev === "call" && s.stack.at(-1).fn === fn);
