// C++ run for real: the code is rewritten, compiled by Clang (WebAssembly, from node_modules), run, and its trace turned into the panel's
// steps (extension/tracer-cpp.js). Each compile takes ~1.5 s: the examples here, the failures and limits in cpp-limits.test.mjs (two files,
// so they run side by side). Skipped without node_modules/@yowasp/clang (`npm install`).
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { EXAMPLES } from "../extension/examples.js";
import { calls, chain, haveClang, lineStep, locOf, tracer, val } from "./cpp-node.mjs";

const cpp = haveClang ? await tracer() : null;
const run = (code, input = "") => cpp.run(code, input, "trace");
const example = (title) => EXAMPLES.find((e) => e.lang === "cpp" && e.title === title);
const runs = new Map();
const runExample = (title) => (runs.has(title) || runs.set(title, run(example(title).code, example(title).input)), runs.get(title));

describe("the examples run, and show what they should", { skip: !haveClang && "no node_modules/@yowasp/clang (npm install)" }, () => {
  for (const ex of EXAMPLES.filter((e) => e.lang === "cpp"))
    test(`${ex.title}: no error, steps, not cut off`, async () => {
      const r = await runExample(ex.title);
      assert.equal(r.error, null);
      assert.ok(r.steps.length > 5);
      assert.equal(r.truncated, false);
      assert.equal(r.lang, "cpp");
    });

  test("Fibonacci: the call tree (15 calls, 5 deep) and its result", async () => {
    const r = await runExample("Fibonacci (call tree)");
    assert.equal(r.result.v, 5);
    assert.equal(calls(r, "fib").length, 15);
    assert.equal(Math.max(...r.steps.map((s) => s.stack.length)), 5);
    const done = r.steps.filter((s) => s.ev === "return" && s.stack.at(-1).fn === "fib" && locOf(s, "n") === 3);
    assert.equal(done[0].ret, 2);
    assert.deepEqual(r.pointers.fib.idx, {}); // (nothing indexes anything here)
  });

  test("Two Sum: the map as it fills, and the answer", async () => {
    const r = await runExample("Two Sum (unordered_map)");
    const s = lineStep(r, 6, 1); // before `int need = ...` on the second pass: i = 1, seen has one entry
    assert.equal(locOf(s, "i"), 1);
    assert.deepEqual(val(locOf(s, "seen"), s.heap), [[2, 0]]);
    assert.deepEqual(val(r.result.v, r.result.heap), [0, 1]);
    assert.deepEqual(r.pointers.twoSum.keys.seen, ["need"]);
    assert.deepEqual(r.pointers.twoSum.idx.nums, ["i"]);
  });

  test("Binary search: lo, hi and mid, and the answer", async () => {
    const r = await runExample("Binary search");
    assert.equal(r.result.v, 4);
    const s = lineStep(r, 6, 0);
    assert.deepEqual([locOf(s, "lo"), locOf(s, "hi"), locOf(s, "mid")], [0, 6, 3]);
  });

  test("Bubble sort: sorted in place, and the caller's list is the one that was sorted", async () => {
    const r = await runExample("Bubble sort (bars)");
    assert.deepEqual(val(r.result.v, r.result.heap), [1, 2, 3, 5, 8, 9]);
    assert.deepEqual(r.pointers.bubbleSort.idx.a, ["j", "n"]); // (j indexes it, n is its size; i only counts the passes)
  });

  test("Reverse a linked list: the nodes, pointing the new way", async () => {
    const r = await runExample("Reverse a linked list");
    const s = lineStep(r, 12, 0); // after the loop: prev is the new head
    assert.deepEqual(chain(s.heap, locOf(s, "prev")), [4, 3, 2, 1]);
    assert.deepEqual(chain(r.result.heap, r.result.v), [4, 3, 2, 1]);
    // a caller sees the nodes the callee changed: head is the tail now (it was the whole list)
    assert.deepEqual(chain(s.heap, locOf(s, "head")), [1]);
  });

  test("Binary tree: 7 nodes, 8 empty ends, and the traversal", async () => {
    const r = await runExample("Binary tree (inorder)");
    assert.equal(calls(r, "inorder").length, 15);
    assert.deepEqual(val(r.result.v, r.result.heap), [1, 2, 3, 4, 5, 6, 7]);
    const root = r.steps.find((s) => s.ev === "call" && s.stack.at(-1).fn === "inorderTraversal");
    const node = root.heap[locOf(root, "root").r];
    assert.equal(node.cls, "TreeNode");
    assert.deepEqual(
      node.a.map(([k]) => k),
      ["val", "left", "right"],
    );
  });

  test("LCS: the table, a grid of 6 x 4, and the answer", async () => {
    const r = await runExample("Longest common subsequence (DP grid)");
    assert.equal(r.result.v, 3);
    const s = lineStep(r, 12, 0); // before the last statement of the loops: dp is built
    const dp = val(locOf(s, "dp"), s.heap).map((row) => val(row, s.heap));
    assert.equal(dp.length, 6);
    assert.ok(dp.every((row) => row.length === 4));
    assert.deepEqual(r.pointers.longestCommonSubsequence.grid, {
      dp: [
        ["i", "m"],
        ["j", "n"],
      ],
    }); // (dp[i][j], and dp[m][n] at the end)
  });

  test("BFS: the queue is drawn from its type, and the order", async () => {
    const r = await runExample("BFS on a graph (queue)");
    assert.deepEqual(val(r.result.v, r.result.heap), [0, 1, 2, 3, 4]);
    assert.deepEqual(r.pointers.bfs.queues, ["q"]);
  });

  test("Min stack: a script: its output, its class's stacks, at the step before the pop", async () => {
    const r = await runExample("Min stack (a class)");
    assert.equal(r.script, true);
    assert.equal(r.out, "min: -3\ntop: 0, min: -2\n");
    const s = r.steps.find((x) => x.ev === "line" && x.line === 10 && x.stack.at(-1).fn === "pop");
    assert.deepEqual(val(locOf(s, "st"), s.heap), [-2, 0, -3]);
    assert.deepEqual(val(locOf(s, "mins"), s.heap), [-2, -3]);
    assert.deepEqual(r.pointers.pop.stacks, ["mins", "st"]);
  });

  test("A plain script: a map of words, a structured binding, text output", async () => {
    const r = await runExample("A plain script (no input)");
    assert.equal(r.out, "most common: the 3\n");
    assert.equal(r.script, true);
  });
});

describe("the same object seen from two frames is one object, as it is now", { skip: !haveClang && "no clang" }, () => {
  test("a vector passed down by reference: every frame shows the same list, filled so far", async () => {
    const r = await run(
      "void fill(vector<int>& out, int n) {\n    if (n == 0) return;\n    out.push_back(n);\n    fill(out, n - 1);\n}\nint main() {\n    vector<int> v;\n    fill(v, 3);\n    return 0;\n}",
    );
    const s = lineStep(r, 2, 3); // the deepest call (n == 0), before its `return`
    const ids = s.stack.map((f) => f.loc.find(([n]) => n === "out" || n === "v")[1].r);
    assert.equal(new Set(ids).size, 1, "the frames hold different objects");
    assert.deepEqual(val(locOf(s, "v", 0), s.heap), [3, 2, 1]); // even main's, which last looked before the calls
  });
});
