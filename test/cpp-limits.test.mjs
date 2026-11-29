// C++ run for real, part two: what goes wrong (and how it is said) and the limits. See cpp.test.mjs.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { haveClang, locOf, tracer } from "./cpp-node.mjs";

const cpp = haveClang ? await tracer() : null;
const run = (code, input = "") => cpp.run(code, input, "trace");

describe("what goes wrong, in the user's words", { skip: !haveClang && "no clang" }, () => {
  test("a syntax error: Clang's message and line", async () => {
    const r = await run("int main() {\n    int x = ;\n    return x;\n}\n");
    assert.match(r.error, /^line 2: expected expression/);
    assert.deepEqual(r.steps, []);
  });
  test("a type error: the line, and Clang's words", async () => {
    const r = await run("int main() {\n    int x = 1;\n    undefined_fn(x);\n    return 0;\n}\n");
    assert.match(r.error, /^line 3: use of undeclared identifier 'undefined_fn'/);
  });
  test("try / catch / throw: said, since exceptions aren't there", async () => {
    const r = await run("int main() {\n    try { return 1; } catch (...) { return 2; }\n}\n");
    assert.match(r.error, /^line 2: cannot use 'try' with exceptions disabled \(exceptions aren't supported/);
  });
  test("a mistake in the input is the input's", async () => {
    const r = await run("int f(int x) { return x; }\n", "f(undefined_name)");
    assert.match(r.error, /^the input: use of undeclared identifier/);
  });
  test("code with its own main doesn't take an input", async () => {
    const r = await run("int main() { return 0; }\n", "f(1)");
    assert.match(r.error, /own main/);
  });
  test("a Solution whose method takes a type we can't make up asks for a call; test cases aren't there yet", async () => {
    const r = await run("class Solution { public: int f(Foo x) { return 0; } };\n");
    assert.match(r.error, /needs a value of type Foo/);
    assert.match((await cpp.run("", "", "signature")).error, /aren't supported for C\+\+ yet/);
  });
  test("division by zero: the run stops at that line, with the exception shown there", async () => {
    const r = await run("int main() {\n    int z = 0;\n    int y = 5 / z;\n    return y;\n}\n");
    assert.equal(r.error, "Division by zero");
    const last = r.steps.at(-1);
    assert.deepEqual([last.ev, last.line, last.exc], ["exception", 3, "Division by zero"]);
  });
  test("abort() (here from vector::at, where there are no exceptions)", async () => {
    const r = await run("int main() {\n    vector<int> v;\n    return v.at(3);\n}\n");
    assert.match(r.error, /aborted/);
  });
});

describe("limits and edge cases", { skip: !haveClang && "no clang" }, () => {
  test("a loop that never ends stops at 1500 steps, cut off (not an error)", async () => {
    const r = await run("int main() {\n    int i = 0;\n    while (true) {\n        i++;\n    }\n}\n");
    assert.equal(r.truncated, true);
    assert.equal(r.error, null);
    assert.equal(r.steps.length, 1500);
  });
  test("deep recursion with big frames works (the stack is 4 MB, not Clang's default 64 KB)", async () => {
    const r = await run(
      "int deep(int n) {\n    char buf[2000];\n    buf[0] = n;\n    return n == 0 ? 0 : 1 + deep(n - 1) + buf[0] * 0;\n}\n",
      "deep(100)",
    );
    assert.equal(r.error, null);
    assert.equal(r.result.v, 100);
  });
  test("output keeps its place among the steps", async () => {
    const r = await run('int main() {\n    for (int i = 0; i < 3; i++) {\n        cout << "i=" << i << endl;\n    }\n    return 0;\n}\n');
    const outs = r.steps.map((s) => s.out).filter((o) => o !== undefined);
    assert.deepEqual(outs, ["i=0\n", "i=0\ni=1\n", "i=0\ni=1\ni=2\n"]);
    assert.equal(r.out, "i=0\ni=1\ni=2\n");
  });
  test("numbers JavaScript can't hold, nan, text, chars and booleans", async () => {
    const r = await run(
      "int main() {\n    long long big = 9000000000000000000LL;\n    double d = 0.1, n = 0.0 / 0.0;\n    char c = 'x';\n    bool b = true;\n    string s = \"hi\";\n    return 0;\n}\n",
    );
    const s = r.steps.filter((x) => x.line === 7)[0];
    assert.deepEqual(
      ["big", "d", "n", "c", "b", "s"].map((k) => locOf(s, k)),
      [{ x: "9000000000000000000" }, 0.1, { x: "nan" }, "x", true, "hi"],
    );
  });
  test("a pointer is followed only if it is a live object: stack, dangling and uninitialized ones are addresses", async () => {
    const r = await run(
      "struct N { int v; N* next; N(int x) : v(x), next(nullptr) {} };\nint main() {\n    N a(5);\n    N* sp = &a;\n    N* p = new N(7);\n    N* un;\n    delete p;\n    return 0;\n}\n",
    );
    assert.equal(r.error, null);
    const s = r.steps.find((x) => x.line === 8 && x.ev === "line");
    assert.equal(typeof locOf(s, "sp").x, "string"); // (a stack object: not followed)
    assert.match(locOf(s, "p").x, /^→ 0x/); // freed: shown as an address, not read
    assert.match(locOf(s, "un").x, /^→ 0x|^$/); // (garbage, or null: either way not followed)
  });
  test("<bits/stdc++.h> works, and code that spells out std:: (LeetCode's own environment is there either way)", async () => {
    const r = await run(
      "#include <bits/stdc++.h>\nint total(std::vector<int>& v) {\n    return std::accumulate(v.begin(), v.end(), 0);\n}\n",
      "std::vector<int> v = {1, 2, 3};\ntotal(v)",
    );
    assert.equal(r.error, null);
    assert.equal(r.result.v, 6);
  });
  test("no main and no input: a call is suggested, and run", async () => {
    const r = await run(
      "class Solution {\npublic:\n    int twoSum(vector<int>& nums, int target) {\n        return nums[0] + target;\n    }\n};\n",
    );
    assert.equal(r.error, null);
    assert.deepEqual(r.guessed, ["twoSum"]);
    assert.equal(r.driver, "vector<int> nums = {5, 2, 8, 1, 9, 3};\nint target = 9;\nSolution().twoSum(nums, target)");
    assert.equal(r.result.v, 14);
  });
  test("a void call as the last expression is fine (there is just no result)", async () => {
    const r = await run('void hello() {\n    cout << "hi" << endl;\n}\n', "hello()");
    assert.equal(r.error, null);
    assert.equal(r.result, null);
    assert.equal(r.out, "hi\n");
  });
});
