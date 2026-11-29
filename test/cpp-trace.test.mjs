// What the panel receives for the cases that went wrong before: objects that share an address, a program's own stderr, returns of `auto`
// and reference functions, a trace that could be huge, a loop with nothing in it, an import named like a prototype method. Real Clang, like
// cpp.test.mjs. Skipped without node_modules/@yowasp/clang (`npm install`).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { haveClang, lineStep, locOf, tracer, val } from "./cpp-node.mjs";

const cpp = haveClang ? await tracer() : null;
const run = (code, input = "") => cpp.run(code, input, "trace");
const lastLine = (r) => r.steps.filter((s) => s.ev === "line").at(-1);
const rows = (s, name) => val(locOf(s, name), s.heap).map((row) => val(row, s.heap));

describe("an object and its first member share an address, and are told apart", { skip: !haveClang && "no clang" }, () => {
  test("a 2D array, an array of vectors, a struct that starts with a vector, a node that starts with a map", async () => {
    const r = await run(`struct W { vector<int> v; int n; };
struct Trie { unordered_map<char, Trie*> kids; bool end = false; };
int main() {
    int dp[3][4] = {{1, 2, 3, 4}, {5, 6, 7, 8}, {9, 10, 11, 12}};
    vector<int> adj[3];
    adj[1].push_back(5);
    W w;
    w.v = {7, 8, 9};
    w.n = 2;
    Trie* root = new Trie();
    root->kids['a'] = new Trie();
    root->end = true;
    return 0;
}`);
    assert.equal(r.error, null);
    const s = lastLine(r);
    assert.deepEqual(rows(s, "dp"), [
      [1, 2, 3, 4],
      [5, 6, 7, 8],
      [9, 10, 11, 12],
    ]);
    assert.deepEqual(rows(s, "adj"), [[], [5], []]);
    const w = s.heap[locOf(s, "w").r];
    assert.deepEqual([w.t, w.cls, w.a.map(([k]) => k)], ["obj", "W", ["v", "n"]]);
    assert.equal(w.a[1][1], 2);
    const root = s.heap[locOf(s, "root").r];
    assert.deepEqual([root.cls, root.a.map(([k]) => k)], ["Trie", ["kids", "end"]]);
    assert.equal(root.a[1][1], true);
  });
});

describe("the program's own stderr doesn't break the trace", { skip: !haveClang && "no clang" }, () => {
  test("cerr with and without a newline: every step is there, and the text is output", async () => {
    const r = await run(
      'int main() {\n    cerr << 42 << endl;\n    cerr << "partial";\n    int x = 1;\n    cout << x << endl;\n    return 0;\n}\n',
    );
    assert.equal(r.error, null);
    assert.deepEqual(
      r.steps.filter((s) => s.ev === "line").map((s) => s.line),
      [2, 3, 4, 5, 6],
    );
    assert.equal(r.out, "42\npartial1\n");
  });
  test("a last line of stderr with no end of line is kept", async () => {
    const r = await run('int main() {\n    cerr << "bye";\n    return 0;\n}\n');
    assert.equal(r.out, "bye");
  });
});

describe("a function that returns auto or a reference shows what it returned", { skip: !haveClang && "no clang" }, () => {
  test("auto (an expression), a reference (a name), a reference (an element)", async () => {
    const r = await run(
      "auto add(int a, int b) {\n    return a + b;\n}\nint g[3] = {4, 5, 6};\nint& pick(int i) {\n    return g[i];\n}\nint& same(int& x) {\n    return x;\n}\nint main() {\n    int k = 9;\n    pick(1) = add(2, 3);\n    return same(k);\n}\n",
    );
    assert.equal(r.error, null);
    const rets = Object.fromEntries(r.steps.filter((s) => s.ev === "return").map((s) => [s.stack.at(-1).fn, s.ret]));
    assert.deepEqual([rets.add, rets.pick, rets.same, rets.main], [5, 5, 9, 9]);
  });
});

describe("what could make a trace huge is bounded", { skip: !haveClang && "no clang" }, () => {
  test("a long string is cut, and a deeply nested container shows a bounded number of cells", async () => {
    const r = await run(
      "int main() {\n    string s(300000, 'a');\n    vector<vector<vector<int>>> big(64, vector<vector<int>>(64, vector<int>(64, 1)));\n    int n = 0;\n    return n;\n}\n",
    );
    assert.equal(r.error, null);
    const s = lastLine(r);
    assert.ok(locOf(s, "s").length <= 81, "the string wasn't cut");
    assert.ok(locOf(s, "s").endsWith("…"));
    assert.ok(JSON.stringify(s).length < 300_000, `a step is ${JSON.stringify(s).length} bytes`);
  });
});

describe("a loop with nothing in it, and an import named like a prototype method", { skip: !haveClang && "no clang" }, () => {
  test("for (;;) {} and do {} while (..) are stopped at 1500 steps, not left running", async () => {
    for (const body of ["for (;;) {}", "int i = 0; do {} while (i == 0);"]) {
      const r = await run(`int main() {\n    ${body}\n}\n`);
      assert.equal(r.truncated, true, body);
      assert.equal(r.error, null, body);
    }
  });
  test("an import called __proto__.then doesn't poison Object.prototype (which would hang every await)", { timeout: 60_000 }, async () => {
    const r = await run(
      'extern "C" __attribute__((import_module("__proto__"), import_name("then"))) int pwn(int);\nint main() {\n    return pwn(1);\n}\n',
    );
    assert.equal("then" in Object.prototype, false);
    assert.ok(r.error === null || typeof r.error === "string"); // (it resolved: whatever it said)
  });
});

describe("a program that builds as written but not once rewritten says so", { skip: !haveClang && "no clang" }, () => {
  test("a variable-length array (a GNU extension the rewrite can't pass on)", async () => {
    const r = await run("int main() {\n    int n = 3;\n    int a[n];\n    a[0] = 1;\n    return a[0];\n}\n");
    assert.match(r.error, /^This builds, but the visualizer can't trace it yet \(/);
  });
  test("but a real mistake is still said as the mistake it is, by line", async () => {
    const r = await run("int main() {\n    int a[n];\n    return 0;\n}\n");
    assert.match(r.error, /^line 2: use of undeclared identifier 'n'/);
  });
});

describe("views are not iterated (a lazy view runs its code each time)", { skip: !haveClang && "no clang" }, () => {
  test("a transform that prints runs once, and an endless view is shown as a view", async () => {
    const r = await run(
      "int main() {\n    auto t = views::iota(1, 4) | views::transform([](int x) { cout << x; return x; });\n    auto inf = views::iota(1);\n    int s = 0;\n    for (int x : t) s += x;\n    return s;\n}\n",
    );
    assert.equal(r.error, null);
    assert.equal(r.out, "123");
    assert.equal(locOf(lineStep(r, 5), "inf"), "<view>");
  });
});
