// The rewrite must not change what a program does. Each snippet is compiled and run twice by the same Clang (WebAssembly): as it is, and
// rewritten + run through tracer-cpp.js; what it prints (including what its constructors and copies print) must be the same. Skipped
// without node_modules/@yowasp/clang (`npm install`).
import assert from "node:assert/strict";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { WASI } from "node:wasi";
import { haveClang, tracer } from "./cpp-node.mjs";

const cpp = haveClang ? await tracer() : null;

/** the program as written (with LeetCode's headers, like the rewritten one has): what it printed, or why it didn't build */
async function original(code) {
  const { runClang } = await import("../node_modules/@yowasp/clang/gen/bundle.js");
  let diag = "";
  const dec = new TextDecoder();
  const lc = "#include <bits/stdc++.h>\nusing namespace std;\n";
  const files = { "lc.hpp": lc, "a.cpp": code, bits: { "stdc++.h": cpp.STDCPP } };
  let out;
  try {
    out = await runClang(
      ["clang++", "-std=gnu++20", "-O0", "-w", "-fno-exceptions", "-I.", "-include", "lc.hpp", "a.cpp", "-o", "prog"],
      files,
      { stderr: (b) => b && (diag += dec.decode(b)) },
    );
  } catch {
    return { diag };
  }
  const dir = mkdtempSync(join(tmpdir(), "cpp-same-"));
  const fd = openSync(join(dir, "out"), "w");
  try {
    const wasi = new WASI({ version: "preview1", stdout: fd, stderr: fd, returnOnExit: true });
    const inst = await WebAssembly.instantiate(await WebAssembly.compile(out.prog), { wasi_snapshot_preview1: wasi.wasiImport });
    wasi.start(inst);
  } finally {
    closeSync(fd);
  }
  const text = readFileSync(join(dir, "out"), "utf8");
  rmSync(dir, { recursive: true });
  return { out: text };
}

const SNIPPETS = {
  "a returned const pointer": `const char* name(int k) { const char* names[] = {"a", "b"}; const char* r = names[k]; return r; }
int main() { cout << name(1) << endl; }`,
  "a returned move-only value": `unique_ptr<int> make(int x) { unique_ptr<int> p = make_unique<int>(x); return p; }
unique_ptr<int> make2(int x) { return make_unique<int>(x * 2); }
int main() { cout << *make(5) << " " << *make2(5) << endl; }`,
  "a type that prints from its constructors, returned by name (no copy or move is added)": `struct T { T() { cout << "ctor "; } T(const T&) { cout << "copy "; } T(T&&) { cout << "move "; } ~T() { cout << "dtor "; } };
T make() { T t; return t; }
int main() { T a = make(); cout << endl; }`,
  "a static method in a class with fields (a LeetCode comparator)": `class Solution {
    int ans = 0;
public:
    static bool cmp(const vector<int>& a, const vector<int>& b) { return a[0] < b[0]; }
    int run(vector<vector<int>>& v) { sort(v.begin(), v.end(), cmp); ans = v[0][0]; return ans; }
};
int main() { vector<vector<int>> v = {{3}, {1}, {2}}; cout << Solution().run(v) << endl; }`,
  "a static method defined outside its class": `class A { int x = 1; public: static int twice(int n); int get() { return x; } };
int A::twice(int n) { return n * 2; }
int main() { cout << A::twice(4) << A().get() << endl; }`,
  "an auto function and a function returning a reference": `auto add(int a, int b) { return a + b; }
int g[3] = {4, 5, 6};
int& pick(int i) { return g[i]; }
int main() { pick(1) = 9; cout << add(2, 3) << g[1] << endl; }`,
  "a 2D array, an array of vectors and a struct whose first member is a vector": `int dp[3][4];
vector<int> adj[3];
struct W { vector<int> v; int n; } w;
int main() { dp[1][2] = 7; adj[1].push_back(5); w.v.push_back(8); w.n = 2; cout << dp[1][2] << adj[1][0] << w.v[0] << w.n << endl; }`,
  "a 128-bit integer": `int main() { __int128 big = 1; big <<= 100; cout << (long long)(big >> 90) << endl; }`,
  "a lazy range": `int main() { auto v = views::iota(1) | views::take(4); int s = 0; for (int x : v) s += x; cout << s << endl; }`,
  "writing to cerr, with and without a newline": `int f(int x) { cerr << "partial"; return x + 1; }
int main() { cerr << 42 << endl; int y = f(1); cout << y << endl; }`,
};

describe("rewriting doesn't change what a program prints", { skip: !haveClang && "no node_modules/@yowasp/clang (npm install)" }, () => {
  for (const [name, code] of Object.entries(SNIPPETS))
    test(name, async () => {
      const want = await original(code);
      assert.ok(!want.diag, `the original doesn't build: ${want.diag}`);
      const got = await cpp.run(code, "", "trace");
      assert.equal(got.error, null);
      assert.equal(got.out, want.out);
    });
});

describe("the one difference the rewrite makes (known: said in the README)", { skip: !haveClang && "no clang" }, () => {
  test("a class-type temporary that is returned is moved once more (logging it needs it materialized, which ends copy elision)", async () => {
    const code = `struct T { T() { cout << "ctor "; } T(T&&) { cout << "move "; } ~T() { cout << "dtor "; } };
T make() { return T(); }
int main() { T b = make(); cout << endl; }`;
    assert.equal((await original(code)).out, "ctor \ndtor ");
    assert.equal((await cpp.run(code, "", "trace")).out, "ctor move dtor \ndtor ");
  });
});
