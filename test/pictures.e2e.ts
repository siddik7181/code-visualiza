// End to end (npm run test:e2e): every picture is drawn where its data says, at every step of a run. The unpacked extension in a real
// Chrome (as extension.e2e.ts), motion reduced so nothing is measured mid-animation; each run is stepped through and checked:
//   - a list's pointer arrow is under the cell its variable's value indexes (past the end: one slot after the last; an error's: the ? slot)
//   - every link of a list, tree, graph or heap starts and ends on its nodes' circles, and runs through no other node
//   - a binary search tree's links go one level down, left to a smaller value and right to a bigger one (so it reads in sorted order)
//   - a heap's tree holds the list's items in order; a call tree's links join a call to the call it made
//   - the current call's picture of its nodes stays one picture while the call goes on (its nodes keep their places)
//   - labels: a pointer's name inside its picture and clear of the others' (and of the lines down to names a row lower); the names over
//     nodes clear of each other and inside the picture
//   - room for rings: what can be ringed (hovered, focused, compared) and shows whole has its ring's 5px inside the box that clips it
// Chrome comes from CHROME_PATH or the usual macOS place; without one, these tests are skipped.
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { fill, pick } from "./ui.ts";
import { EXAMPLES } from "../extension/examples.js";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const EXTENSION = fileURLToPath(new URL("../extension", import.meta.url));
const MAX_STEPS = 300;

let browser: Browser;
let id = "";
const errors: string[] = [];

type Pic = {
  name: string;
  tree: boolean;
  nodes: { text: string; x: number; y: number }[];
  edges: { from: string; to: string; dx: number; dy: number; dashed: boolean; curved: boolean }[];
};

/** Runs in the page: what's wrong with the pictures shown now (problems), and what the node pictures hold (pics). */
function checkPictures(): { problems: string[]; pics: Pic[] } {
  const problems: string[] = [];
  const mid = (r: DOMRect) => ({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 });
  const near = (a: number, b: number, tol = 1.6) => Math.abs(a - b) <= tol;
  const name = (e: Element) => e.closest(".vz-struct")?.querySelector(".vz-sname b")?.textContent || "?";
  const value = (frame: Element, v: string) => {
    const scope = frame.classList.contains("top") ? document.querySelector(".vz-varbar") : frame.querySelector(":scope > .vz-scalars");
    const chip = scope?.querySelector(`.vz-var[data-var="${CSS.escape(v)}"]:not(.gone)`);
    return chip ? chip.lastChild.textContent.trim() : null;
  };
  // lists: their cells 46px apart, indexed 0.., each pointer under the cell its variable's value indexes
  for (const arr of document.querySelectorAll(".vz-arr")) {
    if (!(arr as HTMLElement).offsetParent) continue;
    const frame = arr.closest(".vz-frame");
    const cells = [...arr.querySelectorAll(":scope > .vz-cells > .vz-cell")];
    const real = cells.filter((c) => !c.classList.contains("ghost"));
    const at = (c: Element) => mid(c.getBoundingClientRect()).x;
    real.forEach((c, k) => {
      if (c.querySelector(".vz-i").textContent !== String(k))
        problems.push(`${name(arr)}: cell ${k} is labelled ${c.querySelector(".vz-i").textContent}`);
      if (k && !near(at(c) - at(real[k - 1]), 46)) problems.push(`${name(arr)}: cell ${k} isn't 46px after cell ${k - 1}`);
    });
    for (const p of arr.querySelectorAll(":scope > .vz-ptrs > .vz-ptr")) {
      const tip = mid(p.querySelector("i").getBoundingClientRect());
      const v = (p as HTMLElement).dataset.var && value(frame, (p as HTMLElement).dataset.var);
      if (p.classList.contains("past")) {
        if (!real.length || !near(tip.x, at(real.at(-1)) + 46))
          problems.push(`${name(arr)}: ${p.textContent} (past the end) isn't one slot after the last cell`);
        if (v && v !== String(real.length))
          problems.push(`${name(arr)}: ${p.textContent} = ${v} is drawn past the end of ${real.length} items`);
        continue;
      }
      const cell = cells.find((c) => near(at(c), tip.x));
      if (!cell) problems.push(`${name(arr)}: ${p.textContent} points at no cell`);
      else if (tip.y < cell.getBoundingClientRect().bottom) problems.push(`${name(arr)}: ${p.textContent} overlaps its cell`);
      else if (p.classList.contains("bad") !== cell.classList.contains("ghost"))
        problems.push(`${name(arr)}: ${p.textContent} and the ? slot don't match`);
      else if (p.classList.contains("meta") && cells.indexOf(cell) !== (p.textContent === "front" ? 0 : real.length - 1))
        problems.push(`${name(arr)}: ${p.textContent} isn't at its end of the queue`);
      else if (v && !p.classList.contains("probe") && cell.querySelector(".vz-i").textContent !== v)
        problems.push(`${name(arr)}: ${p.textContent} = ${v} is drawn at index ${cell.querySelector(".vz-i").textContent}`);
    }
  }
  // lists of nodes, trees, graphs and heaps: each link from one node's circle to another's, through no other node
  const nums = (d: string) => [...d.matchAll(/-?\d+(?:\.\d+)?/g)].map(Number);
  const pics: Pic[] = [];
  for (const box of document.querySelectorAll(".vz-nodes")) {
    if (!(box as HTMLElement).offsetParent) continue;
    const svg = box.querySelector(":scope > svg").getBoundingClientRect();
    const heap = box.parentElement.classList.contains("vz-heap"),
      graph = box.classList.contains("vz-graph");
    const nodes = [...box.querySelectorAll(":scope > .vz-node")].map((e) => {
      const r = e.getBoundingClientRect();
      return { text: e.querySelector(".vz-nv").textContent, c: mid(r), R: r.width / 2 };
    });
    const edges: Pic["edges"] = [];
    for (const path of box.querySelectorAll(":scope > svg path.vz-link")) {
      const d = path.getAttribute("d"),
        n = nums(d).map((v, k) => v + (k % 2 ? svg.top : svg.left));
      const [ax, ay, bx, by] = [n[0], n[1], n.at(-2), n.at(-1)];
      const closest = (x: number, y: number) => nodes.map((m) => ({ m, d: Math.hypot(m.c.x - x, m.c.y - y) })).sort((p, q) => p.d - q.d)[0];
      const from = closest(ax, ay),
        to = closest(bx, by);
      const tag = `${name(box)}: the link ${from.m.text}→${to.m.text}`;
      const curved = /[QC]/.test(d);
      if (heap) {
        if (!near(ax, from.m.c.x) || !near(ay, from.m.c.y + 17, 2) || !near(bx, to.m.c.x) || !near(by, to.m.c.y - 17, 2))
          problems.push(`${tag} doesn't join the nodes' centres`);
      } else if (!curved || graph) {
        const R = graph ? 16 : 18;
        if (!near(from.d, R) || !near(to.d, R + 2)) problems.push(`${tag} doesn't start and end on the nodes' circles`);
      }
      if (!heap)
        for (let t = 0.05; t < 0.96; t += 0.05) {
          const u = 1 - t;
          const pt = /C/.test(d)
            ? [0, 1].map((o) => u ** 3 * n[o] + 3 * u * u * t * n[2 + o] + 3 * u * t * t * n[4 + o] + t ** 3 * n[6 + o])
            : /Q/.test(d)
              ? [0, 1].map((o) => u * u * n[o] + 2 * u * t * n[2 + o] + t * t * n[4 + o])
              : [0, 1].map((o) => u * n[o] + t * n[2 + o]);
          const hit = nodes.find((m) => m !== from.m && m !== to.m && Math.hypot(m.c.x - pt[0], m.c.y - pt[1]) < m.R - 2);
          if (hit) {
            problems.push(`${tag} runs through ${hit.text}`);
            break;
          }
        }
      edges.push({
        from: from.m.text,
        to: to.m.text,
        dx: to.m.c.x - from.m.c.x,
        dy: to.m.c.y - from.m.c.y,
        dashed: /dash/.test(path.getAttribute("class")),
        curved,
      });
    }
    if (!heap && !graph)
      pics.push({
        name: name(box),
        tree: edges.some((e) => e.dy > 1),
        nodes: nodes.map((m) => ({ text: m.text, x: m.c.x, y: m.c.y })),
        edges,
      });
  }
  for (const h of document.querySelectorAll(".vz-heap")) {
    const tree = [...h.querySelectorAll(":scope > .vz-nodes > .vz-node .vz-nv")].map((e) => e.textContent).join();
    const list = [...h.querySelectorAll(":scope > .vz-arr .vz-cell .vz-v")].map((e) => e.textContent).join();
    if (tree !== list) problems.push(`heap: its tree holds ${tree}, its list ${list}`);
  }
  // the call tree: each link from a call's bottom middle to the top middle of the call it made
  for (const t of document.querySelectorAll(".vz-ctree")) {
    if (!(t as HTMLElement).offsetParent) continue;
    const svg = t.querySelector("svg").getBoundingClientRect();
    const calls = [...t.querySelectorAll(".vz-cnode")].map((b) => b.getBoundingClientRect());
    for (const path of t.querySelectorAll("path.vz-link")) {
      const n = nums(path.getAttribute("d"));
      const [ax, ay, bx, by] = [svg.left + n[0], svg.top + n[1], svg.left + n.at(-2), svg.top + n.at(-1)];
      if (!calls.some((r) => near(mid(r).x, ax, 1) && near(r.bottom, ay)) || !calls.some((r) => near(mid(r).x, bx, 1) && near(r.top, by)))
        problems.push("call tree: a link doesn't join a call to the call it made");
    }
  }
  // labels: a pointer's name inside its picture, clear of the other names and of the lines going down past them; names over nodes apart
  const box = (e: Element) => e.getBoundingClientRect();
  const hit = (a, b, pad = 0.5) => a.left < b.right - pad && b.left < a.right - pad && a.top < b.bottom - pad && b.top < a.bottom - pad;
  for (const arr of document.querySelectorAll(".vz-arr")) {
    if (!(arr as HTMLElement).offsetParent) continue;
    const a = box(arr);
    const ptrs = [...arr.querySelectorAll(":scope > .vz-ptrs > .vz-ptr")];
    const tags = ptrs.map((p) => ({ p, r: box(p.querySelector("span")) }));
    for (const { p, r } of tags)
      if (r.left < a.left - 0.5 || r.right > a.right + 0.5)
        problems.push(`${name(arr)}: the name ${p.textContent} runs out of the picture`);
    for (let x = 0; x < tags.length; x++)
      for (let y = x + 1; y < tags.length; y++)
        if (hit(tags[x].r, tags[y].r))
          problems.push(`${name(arr)}: the names ${tags[x].p.textContent} and ${tags[y].p.textContent} overlap`);
    for (const p of ptrs) {
      const stem = parseFloat(getComputedStyle(p).getPropertyValue("--stem")) || 0;
      if (!stem) continue;
      const tip = box(p.querySelector("i"));
      const line = { left: mid(tip).x - 0.5, right: mid(tip).x + 0.5, top: tip.top - stem, bottom: tip.top };
      // (behind a name a row above it, which is drawn over it, is how it goes when a wide name covers its cell)
      const z = (e: Element) => +getComputedStyle(e).zIndex || 0;
      for (const q of tags)
        if (q.p !== p && hit(line, q.r, 0) && !(z(q.p) > z(p)))
          problems.push(`${name(arr)}: the line down to ${p.textContent} crosses ${q.p.textContent}`);
    }
  }
  for (const nodes of document.querySelectorAll(".vz-nodes")) {
    if (!(nodes as HTMLElement).offsetParent) continue;
    const b = box(nodes);
    const tags = [...nodes.querySelectorAll(":scope > .vz-node > .vz-nl")].filter((e) => e.textContent).map((e) => ({ e, r: box(e) }));
    for (const { e, r } of tags)
      if (r.left < b.left - 0.5 || r.top < b.top - 0.5) problems.push(`${name(nodes)}: the names ${e.textContent} run out of the picture`);
    for (let x = 0; x < tags.length; x++)
      for (let y = x + 1; y < tags.length; y++)
        if (hit(tags[x].r, tags[y].r))
          problems.push(`${name(nodes)}: the names ${tags[x].e.textContent} and ${tags[y].e.textContent} overlap`);
  }
  // room for rings: a ring doesn't make a box scroll, so one past the edge of what the box that clips its element can scroll to is cut
  const right = document.querySelector(".vz-right");
  for (const e of right.querySelectorAll(".vz-cell, .vz-gc, .vz-node, .vz-var, .vz-ptr > span, .vz-cnode, .vz-sitem, .vz-chip")) {
    if (!(e as HTMLElement).offsetParent || e.closest(".vz-dict")) continue;
    const r = box(e);
    for (let p = e.parentElement; p && p !== right.parentElement; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (cs.overflowX === "visible" && cs.overflowY === "visible") continue;
      // (the edges of what the box can scroll to: a ring past them can't be brought into view)
      const q = box(p),
        L = q.left + p.clientLeft - p.scrollLeft,
        T = q.top + p.clientTop - p.scrollTop,
        R = L + p.scrollWidth,
        B = T + p.scrollHeight;
      if (r.left - 5 < L - 0.5 || r.right + 5 > R + 0.5 || r.top - 5 < T - 0.5 || r.bottom + 5 > B + 0.5)
        problems.push(
          `${e.textContent.trim().slice(0, 16)} (${e.className.split(" ")[0] || "a pointer's name"}): its ring would be cut by ${p.className.split(" ")[0]}`,
        );
      break;
    }
  }
  // the current call's node picture is the same picture as at the last step, while it's the same call
  const top = document.querySelector(".vz-frame.top");
  const nodesBox =
    top &&
    [...top.querySelectorAll(".vz-nodes")].find((b) => !b.classList.contains("vz-graph") && !b.parentElement.classList.contains("vz-heap"));
  const was = (window as any).__vzWas;
  if (was && top && was.top === top && was.box && nodesBox && was.box !== nodesBox)
    problems.push("the call's node picture was drawn afresh (its nodes lost their places)");
  (window as any).__vzWas = { top, box: nodesBox };
  return { problems, pics };
}

/** A binary search tree of distinct numbers, drawn: links one level down, to the left for smaller values; read left to right, sorted. */
function bstProblems(pics: Pic[]) {
  const out = [];
  for (const p of pics.filter((p) => p.tree)) {
    for (const e of p.edges.filter((e) => !e.dashed)) {
      if (!near(e.dy, 58)) out.push(`${p.name}: ${e.from}→${e.to} goes ${Math.round(e.dy)}px down, not one level`);
      if (+e.to < +e.from !== e.dx < 0) out.push(`${p.name}: ${e.to} is drawn ${e.dx < 0 ? "left" : "right"} of ${e.from}`);
    }
    const byX = [...p.nodes].sort((a, b) => a.x - b.x).map((n) => +n.text);
    if (byX.join() !== [...byX].sort((a, b) => a - b).join()) out.push(`${p.name}: reads ${byX} left to right`);
  }
  return out;
}
const near = (a: number, b: number) => Math.abs(a - b) <= 1.5;
/** The list's nodes, left to right. */
const listOrder = (pics: Pic[]) =>
  pics
    .filter((p) => !p.tree)
    .map((p) =>
      [...p.nodes]
        .sort((a, b) => a.x - b.x)
        .map((n) => n.text)
        .join(","),
    );

const idle = (page: Page) =>
  page.waitForFunction(
    () =>
      (!document.querySelector(".vz-play:disabled") && document.querySelector(".vz-count")?.textContent.includes("/")) ||
      document.querySelector(".vz-status.err")?.textContent,
    { timeout: 120_000 },
  );
async function open(): Promise<Page> {
  const page = await browser.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.setViewport({ width: 1280, height: 860 });
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  await page.goto(`chrome-extension://${id}/panel.html`);
  await idle(page);
  return page;
}
async function runCode(page: Page, lang: string, code: string, input: string) {
  await pick(page, "vz-lang", lang);
  await fill(page, "textarea.vz-editor", code);
  await fill(page, "textarea.vz-input", input);
  await page.click(".vz-play");
  await idle(page);
  assert.equal(await page.$eval(".vz-status", (e) => e.textContent), "", "the code ran");
}
/** Steps through the whole run (up to MAX_STEPS), checking the pictures at each step; `more` adds a scenario's own checks. */
async function stepThrough(page: Page, more: (pics: Pic[], step: number, last: boolean) => string[] = () => []) {
  const frames = Number((await page.$eval(".vz-count", (e) => e.textContent)).split(" / ")[1]);
  const problems = new Map<string, number>();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Home");
  const n = Math.min(frames, MAX_STEPS);
  for (let k = 1; k <= n; k++) {
    const { problems: found, pics } = await page.evaluate(checkPictures);
    for (const p of [...found, ...more(pics, k, k === frames)]) if (!problems.has(p)) problems.set(p, k);
    await page.keyboard.press("ArrowRight");
  }
  assert.deepEqual(
    [...problems].map(([p, k]) => `step ${k}: ${p}`),
    [],
  );
}

describe("the pictures, step by step in Chrome", { skip: !existsSync(CHROME) && `no Chrome at ${CHROME} (set CHROME_PATH)` }, () => {
  before(async () => {
    if (!existsSync(`${EXTENSION}/vendor/clang/bundle.js`))
      execSync("npm run vendor:clang", { cwd: fileURLToPath(new URL("..", import.meta.url)), stdio: "ignore" });
    browser = await puppeteer.launch({ executablePath: CHROME, headless: true, pipe: true, enableExtensions: true });
    id = await browser.installExtension(EXTENSION);
  });
  after(async () => {
    await browser?.close();
    assert.deepEqual(errors, [], "the panel threw");
  });

  test("every example", async () => {
    const page = await open();
    for (const [n, ex] of EXAMPLES.entries()) {
      await pick(page, "examples", String(n));
      await idle(page);
      await stepThrough(page).catch((e) => assert.fail(`${ex.lang} · ${ex.title}\n${e.message}`));
    }
    await page.close();
  });

  test("pointers are the places the code moves along: not a size it's given (k), nor a count; long names stay inside and apart", async () => {
    const page = await open();
    // the median of each window: k is a size (nums[i + 1 - k], window[:k - k // 2]) and max_heap_live a count started from len(): only i
    // points into nums
    await runCode(
      page,
      "python",
      "class Solution:\n    def medianSlidingWindow(self, nums: list[int], k: int) -> list[float]:\n        window, max_heap, min_heap, res = [], [], [], []\n        max_heap_size, max_heap_live = k - k // 2, 0\n        for i in range(len(nums)):\n            if i <= k - 2:\n                window.append((nums[i], i))\n            if i == k - 2:\n                window.sort()\n                max_heap = [(-v, idx) for v, idx in window[:max_heap_size]]\n                heapify(max_heap)\n                max_heap_live = len(max_heap)\n                min_heap = window[max_heap_size:]\n                heapify(min_heap)\n            if i >= k - 1:\n                heappush(max_heap, (-nums[i], i))\n                max_heap_live += 1\n                res.append(-max_heap[0][0])\n                if nums[i + 1 - k] <= -max_heap[0][0]:\n                    max_heap_live -= 1\n        return res",
      "[1,3,-1,-3,5,3,6,7]\n3",
    );
    const pointers = new Set<string>();
    await stepThrough(page, () => []);
    const frames = Number((await page.$eval(".vz-count", (e) => e.textContent)).split(" / ")[1]);
    await page.keyboard.press("Home");
    for (let k = 0; k < frames; k++) {
      (await page.$$eval(".vz-ptr:not(.probe)", (ps) => ps.map((p) => p.textContent))).forEach((n) => pointers.add(n));
      await page.keyboard.press("ArrowRight");
    }
    assert.deepEqual([...pointers].sort(), ["i"]);
    // two pointers with long names, from both ends to the middle: their names stay inside the list and clear of each other
    await runCode(
      page,
      "python",
      "def maxArea(height):\n    left_index, right_index = 0, len(height) - 1\n    best_area = 0\n    while left_index < right_index:\n        best_area = max(best_area, (right_index - left_index) * min(height[left_index], height[right_index]))\n        if height[left_index] < height[right_index]:\n            left_index += 1\n        else:\n            right_index -= 1\n    return best_area",
      "maxArea([1,8,6,2,5,4,8,3,7])",
    );
    await stepThrough(page);
    // a lookup's long name (temperatures[stack[-1]]) covering the cell next to it: the pointer there still gets a row (its line behind it)
    await runCode(
      page,
      "python",
      "def dailyTemperatures(temperatures):\n    res = [0] * len(temperatures)\n    stack = []\n    for i, t in enumerate(temperatures):\n        while stack and temperatures[stack[-1]] < t:\n            j = stack.pop()\n            res[j] = i - j\n        stack.append(i)\n    return res",
      "dailyTemperatures([73,74,75,71,69,72,76,73])",
    );
    await stepThrough(page);
    await page.close();
  });

  test("a binary search tree reads in order: built leaves first, walked by a stack (Python) and by recursion (JavaScript)", async () => {
    const page = await open();
    await runCode(
      page,
      "python",
      "one = TreeNode(1, None, TreeNode(2))\nthree = TreeNode(3, one, TreeNode(4))\neight = TreeNode(8, None, TreeNode(10, TreeNode(9)))\nroot = TreeNode(5, three, eight)\nnode = root\nwhile node:\n    node = node.left",
      "",
    );
    await stepThrough(page, bstProblems);
    await runCode(
      page,
      "javascript",
      "/** @param {TreeNode} root */\nvar inorderTraversal = function (root) {\n  const out = [];\n  const walk = (node) => {\n    if (!node) return;\n    walk(node.left);\n    out.push(node.val);\n    walk(node.right);\n  };\n  walk(root);\n  return out;\n};",
      "root = [5,3,8,1,4,null,10,null,2,null,null,9]",
    );
    await stepThrough(page, bstProblems);
    await page.close();
  });

  test("a linked list reads in its own order: built from its tail, with a cycle, seen first at its end; relinked in its places", async () => {
    const page = await open();
    await runCode(page, "python", "c = ListNode(3)\nb = ListNode(2, c)\na = ListNode(1, b)\nhead = a", "");
    await stepThrough(page, (pics, _, last) => (last && listOrder(pics).join() !== "1,2,3" ? [`reads ${listOrder(pics)}`] : []));
    const cycle =
      "nodes = [ListNode(v) for v in [3, 2, 0, -4, 7, 9]]\nfor a, b in zip(nodes, nodes[1:]):\n    a.next = b\nnodes[-1].next = nodes[1]\nslow = fast = nodes[0]\nwhile fast and fast.next:\n    slow, fast = slow.next, fast.next.next\n    if slow is fast:\n        break";
    await runCode(page, "python", cycle, "");
    await page.keyboard.press("End"); // (first seen at its end)
    assert.deepEqual(listOrder((await page.evaluate(checkPictures)).pics), ["3,2,0,-4,7,9"]);
    await runCode(page, "python", cycle, "");
    await stepThrough(page, (pics) => pics.flatMap((p) => (p.nodes.length === 6 ? [] : [`${p.nodes.length} of the 6 nodes drawn`])));
    // odd / even: relinking skips over nodes (the links arc under them); merge: a dummy head goes before the list it's linked to
    await runCode(
      page,
      "python",
      "class Solution:\n    def oddEvenList(self, head):\n        odd, even = head, head.next\n        even_head = even\n        while even and even.next:\n            odd.next = even.next\n            odd = odd.next\n            even.next = odd.next\n            even = even.next\n        odd.next = even_head\n        return head",
      "head = [1,2,3,4,5,6,7]",
    );
    await stepThrough(page);
    await runCode(
      page,
      "python",
      "class Solution:\n    def mergeTwoLists(self, list1, list2):\n        dummy = ListNode(0)\n        tail = dummy\n        while list1 and list2:\n            if list1.val <= list2.val:\n                tail.next, list1 = list1, list1.next\n            else:\n                tail.next, list2 = list2, list2.next\n            tail = tail.next\n        tail.next = list1 or list2\n        return dummy.next",
      "list1 = [1,2,4]\nlist2 = [1,3,4]",
    );
    await stepThrough(page, (pics, _, last) =>
      last && !listOrder(pics)[0]?.startsWith("0,") ? [`the dummy head isn't first: ${listOrder(pics)}`] : [],
    );
    await page.close();
  });
});
