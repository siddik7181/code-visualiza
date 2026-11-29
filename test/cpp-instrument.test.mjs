// The C++ instrumenter (extension/cpp-instrument.js): what it writes into the code, and what it reads out of it. No compiler here (see
// cpp.test.mjs for the code actually running): these check the text, so they are fast.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { EXAMPLES } from "../extension/examples.js";
import { analyse, driverMain, hasMain, instrument, nodeTypes, outline, suggest } from "../extension/cpp-instrument.js";
import { parser } from "./cpp-node.mjs";

const p = await parser();
const root = (code) => p.parse(code).rootNode;
const inst = (code) => instrument(root(code), code);
const hooks = (text) => text.split("\n").flatMap((l, i) => [...l.matchAll(/VZ_S\((\d+)/g)].map((m) => [Number(m[1]), i + 1]));

const NASTY = `int g = 1;
struct S { int a; static int s; S* next; } sv;
class C {
    int x, *p;
    static const int K = 3;
public:
    C(int v) : x(v), p(nullptr) { x += 1; }
    auto f() { return x; }
    int& ref() { return x; }
    constexpr int cx() const { return 1; }
    bool operator<(const C& o) const { return x < o.x; }
    ~C() {}
    vector<int> g2(int n) {
        for (int i = 0; i < n; i++) if (i % 2) continue; else x++;
        switch (n) { case 1: x = 2; break; default: { int z = 3; x = z; } }
        auto cmp = [&](int a, int b) { return a < b; };
        do x--; while (x > 0);
        if (int q = x) x = q; else if (n > 2) { x = 0; } else x = 9;
        return {x, n};
    }
};
template <class T> T idt(T v) { return v; }
`;

describe("the rewrite keeps every line where it was", () => {
  for (const [name, code] of [
    ["a file of awkward constructs", NASTY],
    ...EXAMPLES.filter((e) => e.lang === "cpp").map((e) => [e.title, e.code]),
  ]) {
    test(name, () => {
      const out = inst(code);
      assert.equal(out.split("\n").length, code.split("\n").length, "a line was added or removed");
      for (const [n, at] of hooks(out)) assert.equal(n, at, `a hook says line ${n} but sits on line ${at}`);
    });
  }
});

describe("what gets a hook, and what doesn't", () => {
  const out = inst(NASTY);
  const line = (n) => out.split("\n")[n - 1];
  test("a function gets a frame with its parameters, then a hook per statement", () => {
    assert.match(line(13), /vector<int> g2\(int n\) \{VZ_F\("g2", 13, n\);/);
    assert.match(line(14), /VZ_S\(14, n, x, p, g, sv\); for/);
  });
  test("a variable is in scope only after its declaration, innermost first", () => {
    assert.match(line(15), /default: \{ VZ_S\(15, n, x, p, g, sv\); int z = 3; VZ_S\(15, n, z, x, p, g, sv\);/); // z appears after `int z`
    assert.match(line(16), /VZ_S\(16, n, x, p, g, sv\); auto cmp/);
    assert.match(line(17), /VZ_S\(17, n, cmp, x, p, g, sv\); do/); // cmp is in scope after its line
  });
  test("a body that is one statement gets braces to hold its hook (if / else if / else, for, do)", () => {
    assert.match(
      line(14),
      /for \(int i = 0; i < n; i\+\+\) \{ VZ_S\(14, n, i, x, p, g, sv\); if \(i % 2\) \{ VZ_S\([^)]*\); continue; \} else \{ VZ_S\([^)]*\); x\+\+; \} \}/,
    );
    assert.match(line(17), /do \{ VZ_S\([^)]*\); x--; \} while \(x > 0\);/);
    assert.match(
      line(18),
      /if \(int q = x\) \{ VZ_S\(18, n, cmp, q, x[^)]*\); x = q; \} else if \(n > 2\) \{ VZ_S\([^)]*\); x = 0; \} else \{ VZ_S\([^)]*\); x = 9; \}/,
    );
  });
  test("a returned value is wrapped in its function's type: braces stay braces, an expression gets parentheses", () => {
    assert.match(line(19), /return vz::R<vector<int>>\(19, \{x, n\}\);/);
    assert.match(line(22), /return vz::R<T>\(22, \(v\)\);/);
  });
  test("what can't or shouldn't be wrapped keeps its returns: auto, a reference, a constructor", () => {
    assert.match(line(8), /return x;/);
    assert.match(line(9), /return x;/);
    assert.doesNotMatch(line(7), /vz::R/);
  });
  test("not instrumented: a lambda's body, an operator, a destructor, a constexpr function", () => {
    assert.match(line(16), /auto cmp = \[&\]\(int a, int b\) \{ return a < b; \};/);
    assert.equal(line(11), "    bool operator<(const C& o) const { return x < o.x; }");
    assert.equal(line(12), "    ~C() {}");
    assert.equal(line(10), "    constexpr int cx() const { return 1; }");
  });
  test("a method sees its class's fields (not the static ones: binding a reference to one needs a definition) and the globals before it", () => {
    assert.match(line(13), /VZ_F/);
    assert.doesNotMatch(out, /VZ_S\([^)]*\bK\b/);
    assert.match(line(14), /x, p, g, sv/);
  });
  test("a class is described to the panel (its fields, a friend for the private ones); `struct S {...} sv;` is not", () => {
    assert.match(line(3), /^class C \{template <class V> friend void vz_visit\(const C &, V &\); /);
    assert.match(line(21), /template <class V> void vz_visit\(const C &n, V &v\) \{ v\.cls\("C"\); v\("x", n\.x\); v\("p", n\.p\); \}/);
    assert.doesNotMatch(line(2), /vz_visit/);
  });
  test("a switch's statements are hooked, a case's value is not", () => {
    assert.match(line(15), /case 1: VZ_S\(15[^)]*\); x = 2; VZ_S\(15[^)]*\); break;/);
  });
});

describe("what it reads out of the code", () => {
  test("hasMain", () => {
    assert.equal(hasMain(root("int main() { return 0; }")), true);
    assert.equal(hasMain(root("int main(int argc, char** argv) {}")), true);
    assert.equal(hasMain(root("class A { int main() { return 1; } };")), false);
    assert.equal(hasMain(root("int f() { return 1; }")), false);
  });

  test("ListNode / TreeNode that the code uses but doesn't define are supplied, with the builders", () => {
    const used = nodeTypes(root("ListNode* f(ListNode* h) { return h; }"));
    assert.deepEqual(used.added, ["ListNode"]);
    assert.match(used.prefix, /^struct ListNode \{/);
    assert.match(used.helpers, /linked\(/);
    assert.doesNotMatch(used.prefix + used.helpers, /TreeNode/);
    assert.deepEqual(nodeTypes(root("struct ListNode { int v; ListNode* next; }; ListNode* f(ListNode* h) { return h; }")).added, []);
    assert.deepEqual(nodeTypes(root("int f(int x) { return x; }")).added, []);
    assert.match(nodeTypes(root("int f(TreeNode* t) { return 0; }")).helpers, /tree\(/);
  });

  test("the input is the body of main; its last expression is the result", () => {
    const m = (d) => driverMain(p, d);
    assert.match(m("fib(5)").main, /^int main\(\) \{\nvz::result\(\[&\]\(\) -> decltype\(auto\) \{ return \(fib\(5\)\); \}\);\n\}/);
    assert.match(
      m("vector<int> v = {1, 2};\nSolution().f(v);").main,
      /vector<int> v = \{1, 2\};\nvz::result\(\[&\]\(\) -> decltype\(auto\) \{ return \(Solution\(\)\.f\(v\)\); \}\);/,
    );
    assert.doesNotMatch(m("int x = 3;").main, /vz::result/); // (a declaration has no value)
    assert.deepEqual(m("").main, "int main() {}\n");
    assert.match(m("fib(5 +").error, /isn't valid C\+\+/);
  });

  test("a call to start with: a Solution's first method, else the last function; each parameter declared from its type", () => {
    const s = suggest(
      root("class Solution { public: int helper(int a) { return a; } int twoSum(vector<int>& nums, int target) { return 0; } };"),
    );
    assert.deepEqual(s, { driver: "int a = 3;\nSolution().helper(a)", guessed: ["helper"] });
    assert.deepEqual(suggest(root("int f(int x) { return x; } int g(vector<int>& nums, int target) { return 0; }")), {
      driver: "vector<int> nums = {5, 2, 8, 1, 9, 3};\nint target = 9;\ng(nums, target)",
      guessed: ["g"],
    });
    assert.match(suggest(root("int f(Foo x) { return 0; }")).why, /needs a value of type Foo/);
    assert.deepEqual(suggest(root("ListNode* r(ListNode* head) { return head; }")), {
      driver: "ListNode* head = linked({1, 2, 3, 4, 5});\nr(head)",
      guessed: ["r"],
    });
    assert.match(
      suggest(root("struct ListNode { int v; ListNode* next; }; ListNode* r(ListNode* head) { return head; }")).why,
      /needs a value of type ListNode\*/,
    ); // (no linked() when the code has its own)
    assert.match(suggest(root("int main() { return 0; }")).why, /no function/i);
  });

  test("the code as a tree of statements", () => {
    const o = outline(root(NASTY));
    assert.deepEqual(
      o.map((i) => [i.t, i.l]),
      [
        ["decl", 1],
        ["class", 3],
        ["function", 22],
      ], // (`struct S {...} sv;` only defines a type)
    );
    const cls = o.find((i) => i.t === "class");
    assert.deepEqual(
      cls.c.map((m) => [m.t, m.l]),
      [
        ["method", 7],
        ["method", 8],
        ["method", 9],
        ["method", 10],
        ["method", 11],
        ["method", 12],
        ["method", 13],
      ],
    );
    const g2 = cls.c.find((m) => m.l === 13);
    assert.deepEqual(
      g2.c.map((i) => i.t),
      ["for", "switch", "decl", "do", "if", "else if", "else", "return"],
    );
    assert.deepEqual(
      g2.c.find((i) => i.t === "switch").c.map((i) => i.t),
      ["case", "default"],
    );
  });

  test("which variables index which containers, and which are stacks / queues / heaps (by their declared type)", () => {
    const a = analyse(
      root(`class A { stack<int> st; queue<int> q; priority_queue<int> pq;
  int f(vector<int>& nums, vector<vector<int>>& g, unordered_map<int,int>& seen, int target) {
    for (int i = 0; i < nums.size(); i++) { int need = target - nums[i]; if (seen.count(need)) return g[i][i]; seen[nums[i]] = i; }
    int n = nums.size();
    return nums[n - 1];
  } };`),
    );
    assert.deepEqual(a.f.idx.nums, ["i", "n"]);
    assert.deepEqual(a.f.keys.seen, ["need"]);
    assert.deepEqual(a.f.grid, { g: [["i"], ["i"]] });
    assert.deepEqual([a.f.stacks, a.f.queues, a.f.heaps], [["st"], ["q"], ["pq"]]);
    assert.equal(a.f.acc.length + a.f.probes.length, 0); // (the rest of the record is there, empty: the panel reads it)
  });
});
