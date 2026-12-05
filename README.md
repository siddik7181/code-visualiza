# Visualiza

A Chrome extension that explains Python, JavaScript and C++ code by running it step by step. Select code on any page (a tutorial, Stack
Overflow, GitHub, a LeetCode solution), right-click, choose **Explain this with Visualiza**, and the side panel replays it while you watch
the data change. The code really runs, inside the extension and offline (Python is CPython 3.14 via [Pyodide](https://pyodide.org);
JavaScript runs in [Sval](https://github.com/Siubaak/sval), an interpreter; C++ is compiled by [Clang](https://clang.llvm.org), built for WebAssembly, and the
program really runs); nothing is sent anywhere, and no AI is involved.

**Try it in the browser, no install: <https://siddik7181.github.io/code-visualiza/>** (the same visualizer with the examples and a code box;
the right-click menu and side panel are what the extension adds).

## Install

`npm install && npm run compile` once, then `chrome://extensions` → turn on **Developer mode** → **Load unpacked** → pick the `extension/` folder. (Chrome 116 or later.)

C++ needs its compiler (~100 MB, so it isn't in git): `npm run vendor:clang` once, before loading the folder. Python and
JavaScript work without it, and a C++ run says what is missing.

- Select code on a page → right-click → **Explain this with Visualiza**. The language is told from the code; the menu above the editor
  switches it.
- Or click the toolbar icon: the panel opens with examples, and you can type or paste code in it. The code is always editable, in colour (editing
  clears the run; **Ctrl+Enter** runs it again), and **⌘V** / **Ctrl+V** anywhere in the panel pastes code or test cases and runs them.
- The **open in a tab** button (top right) opens the same thing in a tab, for more room (big call trees, two columns).

## What it shows

- **Data**: every frame on the call stack with its variables, each drawn by what it is and how the code uses it: arrays with their index
  pointers (and a `lo..hi` window), bars for lists sorted in place, grids (DP tables, boards), dicts, sets, linked lists, binary trees,
  graphs from adjacency lists, heaps as trees, stacks, queues, intervals on a number line, the bits of a number. The current call and its
  two callers are open; callers are indented and connected to show the call chain, with a line badge showing where each is paused (hover
  it to highlight that line in the code). Click a frame's header to open or close it. One colour marks what the line that just ran did:
  what it looked at (compared, read) is ringed, what it changed (wrote, swapped) is filled. In sorting code a bracket marks the items
  already in their sorted place. Hover a marked cell for what it means.
- **When the code recurses**, the Data view shows the tree of its calls above the current call's data: the run's map, growing as it
  plays. The calls on the stack form the path to the current one, a caller waiting on a call shows its line with what's come back so
  far (`1 + ?`), and finished calls show what they returned. A call that redoes an earlier call (same arguments, and it recurses again)
  is dashed, with how many calls a memo / cache would save. Click a call to jump to it.
- **Pointers**: a pointer is a variable the code moves along a list: an index (`nums[i]`), a midpoint's ends (`lo`, `hi`), a slice's
  moving end. A size the code is given isn't one (`k` in `nums[i + 1 - k]` or `nums[:k]`, `size = k - k // 2`), nor a count that starts
  from `len()` and then goes its own way; a helper's, a recursion's or a design problem's parameters are, since each call gets others.
  The names at one index share its arrow, a name wider than its cell stays inside the picture, and names that would run into their
  neighbours' go a row lower, with a line up to their cell (the names over nodes go a row higher instead). A hovered or focused
  variable's rings are never cut off by the box a picture scrolls in.
- **How the structures relate**: the items and cells the line that ran read and wrote (a copied value flies from one to the other), and in
  a DP table the cells not filled yet (dashed), so `dp[a] = min(dp[a], dp[a - c] + 1)` shows where the value came from (a table over two strings has their letters
  on its rows and columns). A sliding window's `left` is drawn with `right` even when the code never indexes with it. A stack of indexes
  marks the items it holds (monotonic stack). In divide and conquer, when a call receives a slice of its caller's list, the caller's cells
  passed to the callee are marked. A graph is drawn in layers (topological, or by distance from the source when it's weighted)
  with its edge weights; its nodes show what the other variables say about them (in `seen`, waiting in the queue / heap, `dist` /
  `indegree` per node), and the neighbour the loop is on is named, with the edge to it. A grid shows a recursion's way down (the cells
  its callers are at), a visited set of `(r, c)` and a queue of them. A lookup that misses (`6 in seen` → no) is shown as a dashed row.
- **The story**: above the pictures, one sentence for the line that just ran ("`seen[2]` is `0`", "`7 < 11` is true, so the if block
  runs", "`fib` returns `2`"), under where the run is (the loop's pass, or the calls down to the current one). The line that ran is
  highlighted in the code. An error says what went wrong and why: an index out of range shows the slot it asked for (`?`) and tags the
  line that set the index up ("← j became 5 here").
- **A steady view**: the current call's variables sit in one row right under the sentence, each in the same place for the whole call (one
  out of scope between a loop's passes stays, greyed). Nothing jumps from one step to the next: the variables and each picture keep the
  most room they've needed, and the sentence the most the last few steps needed. Many variables wrap to a few rows, then the row scrolls
  (keeping the ones the line changed in view); a long value is cut short, its tooltip has it whole. When the code recurses, the call tree
  takes what it needs, up to about half the column (most of it when the calls hold only numbers, as `fib(n)`'s do), and the data the rest; the divider between them sets the tree's height (remembered,
  double-click to reset). The pictures scroll in their own box (and a picture too big for it in its own), never the page, and each scrolls
  by itself to keep what the line touched in view. A key held down (or the timeline dragged) steps without animating, so the pictures
  keep up.
- **Linked lists keep their places**: a list's nodes stay where they are while the code relinks them (reversing a list turns its arrows),
  for the whole call, even after the variable that named the list becomes `None`. A node the list gains goes next to the node it links
  to (a list built from its tail, a dummy head, a node inserted in the middle), and a link past other nodes arcs under them (one back,
  over them), never through them. A tree is drawn from its own root, however it was built.
- **With no run to show**, the pictures' column says why, in its middle: the run being made (the first of a language loads its engine),
  the code changed since, or a run that couldn't start (its reason is under the input). A run made while one is shown dims the pictures
  until the new one replaces them.
- **Timeline**: the run as a slider, by the back, play and next buttons and the step count; click or drag to go there.
- **Code tree**: a tab over the code shows the code that ran as a tree of statements (from the language's own parser), with the
  statements around the current line marked and how many times each one has run (back to **Code** to edit it). Click a statement, or a
  line of the code, to jump to the next time it runs.

Keys: **←** / **→** step, **Home** / **End**, **space** plays. **Shift+→** steps over a line's calls (**Shift+←** back over them),
**Shift+↑** steps out to the current call's return, **Shift+↓** goes to the loop's next pass. The **⋯** menu has the same moves and the
speed.

## What it runs

Python, JavaScript and C++, the same way (C++ has its own section after this one):

- **A script**: the input stays empty and the code runs as is (its top level is traced; `print` / `console.log` output is shown).
- **Functions**: write the call in the input (`fib(5)`), or leave it empty and a call is suggested from the parameter names and how the code
  uses them (a LeetCode-style `var maxProfit = function (prices)` too).
- **A class**: write the calls (`s = MinStack()` / `const s = new MinStack()`, `s.push(1)`, ...). A LeetCode-style Python `class Solution`
  gets a suggested call on its method; a JavaScript class, or a design problem written with `X.prototype.m = function`, gets calls.
- **LeetCode test cases**: paste the code from LeetCode's editor as it is, and its test cases into the input as LeetCode shows them: the
  Testcase tab's values (one per line, or each under its name), a problem's examples (`Input: nums = [2,7,11,15], target = 9`,
  `Output: [0,1]`), a design problem's two lines (`["MinStack","push",...]` / `[[],[-2],...]`), or a Test Result. They become calls of
  the code's function (`null` → `None` in Python), with a list built into the `ListNode`, `TreeNode` or graph `Node` a parameter is (from
  its type hint, JSDoc or docstring, or how the code uses it). Several cases get a tab each; every case is run, and its tab is
  marked with how it came out — the answer checked against the expected one (✓, ✓ in another order, ✗), an error (⚠, with the
  message), or cut off (⋯) — so you see at a glance which input causes what, with a line naming the ones that failed and their
  reasons. Click a tab to replay that case. Code pasted for another problem clears the old test cases.
- Selected code is cleaned up first: common indentation removed (a method copied out of its class), non-breaking spaces made spaces.
- Built in, no import or definition needed: `linked([1, 2, 3])` (a linked list), `tree([3, 9, 20, None, None, 15, 7])` (a binary tree,
  level order; `null` in JavaScript), `graph({1: [2], 2: [1]})`, `ListNode`, `TreeNode`; in Python also `heapq`, `deque`, `defaultdict`,
  `Counter`, `bisect`, `math`, `List`, `Optional`, `inf` and friends.
- Limits: a run stops after 1,500 steps, and after 20 seconds (a builtin that never returns). Code selected inside some editors (Monaco,
  CodeMirror) isn't a page selection: copy it into the panel instead.
  - Python: the standard library only (no numpy); `input()` can't ask for typing, so put the value in the code.
  - JavaScript: no DOM, no `import`; generator and async functions run but show no steps of their own, and neither do one-line arrow
    callbacks passed to a call (sort comparators, `map` / `filter`), as builtins don't.

## C++

C++ is **compiled and run for real**, not interpreted, so what you see is what C++ did: integer widths and overflow, `unordered_map` order,
real pointers, real compile errors. Before it is compiled the code is rewritten to report each step (a call to a hook inserted before every
statement, on the same line, so line numbers don't move; `extension/cpp-instrument.js`, `extension/vz.hpp`). The same panel then draws it:
arrays with their index pointers, grids, maps, sets, stacks, queues, heaps, linked lists and trees (`ListNode*`, `TreeNode*` and your own
structs), the call tree, and the story of each line.

- **A script**: code with its own `main` runs as is (`cout` output is shown).
- **A function or class**: the input is the body of `main`; if its last statement is an expression, its value is the result.
  `vector<int> nums = {2, 7, 11, 15};` then `Solution().twoSum(nums, 9)`. Left empty, a call is suggested from the parameter types.
- **LeetCode's environment** is there: `using namespace std` and every standard header (`<bits/stdc++.h>` too), and a `ListNode` / `TreeNode`
  when the code uses one it doesn't define, with `linked({1, 2, 3})` and `tree({3, 9, 20, null, null, 15, 7})` to build one. LeetCode's pasted
  _test cases_ aren't read for C++ yet: write the call.
- Limits: a run stops after 1,500 steps. **No exceptions** (`try` / `throw` don't compile: said with the line), no input (`cin` reads
  nothing), no threads, one file. Not shown step by step: lambdas, operators, destructors, `constexpr` functions, and the members of class
  templates (they run). A program that builds but that the visualizer can't rewrite (a variable-length array, say) is told so, by line.
- What differs from running it without the visualizer: a returned temporary of a class type is moved once more (a move constructor that
  prints prints one extra time); a lazy view (`views::iota`, `transform`) is shown as `<view>` and never iterated (that would run its code
  again); reading an uninitialized variable shows what was in memory, as in C++; a pointer from `malloc` isn't followed (one from `new` is);
  what a program writes to `cerr` is output, like `cout`.
- The compiler loads on the first C++ run (a few seconds, no network); each run then takes ~1.5 s to compile.

## Privacy and permissions

- `contextMenus`, `sidePanel`: the menu item and the panel.
- `activeTab`, `scripting`: read the selected text, with its line breaks, from the tab you right-clicked, only at that click (the menu's own
  copy of the selection loses line breaks, which breaks Python).
- `storage`: hand the selection to the panel (`storage.session`, cleared when the browser closes).
- The code runs in a worker inside the extension that can't reach the network (`connect-src 'self'`), so code from a page can't send
  anything anywhere.

## Files

| File                                       | What it does                                                                                                                                                      |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/background.ts`                        | The menu item and toolbar button: reads the selection, opens the panel, hands the code over                                                                       |
| `src/selection.ts`                         | The function `background.ts` runs in the page to read the selection with its line breaks                                                                          |
| `src/ui/panel.tsx`, `extension/panel.html` | The side panel (also a tab): takes code from the menu or the open-in-a-tab button                                                                                 |
| `src/ui/App.tsx`, `src/ui/parts.tsx`       | The page (React + [Cloudflare's Kumo](https://kumo-ui.com)): code editor, input, test cases, caption, output, timeline and controls; runs the code                |
| `src/ui/highlight.ts`                      | The code's colours (Shiki, in Kumo's themes), built apart into `extension/highlight/`, each language's grammar loaded when it first shows                         |
| `src/ui/mount.tsx`                         | Renders the page, with Kumo's light / dark mode following the system's                                                                                            |
| `src/styles/app.css`                       | The page's styles: Kumo's tokens and components on Tailwind v4, plus the editor and timeline; built to `extension/style.css`                                      |
| `src/styles/visualizer.css`                | The pictures' styles (frames, arrays, grids, graphs, trees, call tree, code tree), in Kumo's tokens                                                               |
| `src/visualizer.ts`                        | The player (`createPlayer`): replays a trace as the pictures, call tree and code tree in the boxes the page gives it, and tells the page what to show around them |
| `src/story.ts`                             | Turns a trace into a line-by-line story (frames, chapters, captions)                                                                                              |
| `src/tracer.ts`                            | JavaScript: rewrites the code to report each step, runs it in Sval, and records the same trace as `tracer.py`                                                     |
| `src/tracer-cpp.ts`                        | C++: compiles the rewritten code with Clang, runs it, and turns its trace into the same steps as `tracer.py`                                                      |
| `src/cpp-instrument.ts`                    | C++: reads the code with tree-sitter and rewrites it to report each step; also its statement tree, index pointers and a starting call                             |
| `src/worker.ts`                            | Runs the tracers off the page's thread; a run that hangs is stopped by terminating the worker                                                                     |
| `src/examples.ts`                          | The examples in the panel                                                                                                                                         |
| `src/leetcode.ts`                          | LeetCode test cases pasted in the input: read from each way LeetCode shows them, turned into calls, results checked                                               |
| `src/ui/web.tsx`, `site/index.html`        | The web build's page: the visualizer without the extension hand-offs, for GitHub Pages                                                                            |
| `extension/manifest.json`                  | The extension (Manifest V3); `npm run compile` emits compiled `.js` files from `src/` into `extension/`                                                           |
| `extension/tracer.py`                      | Python: runs the code under `sys.settrace` and records each step (line, call, return) with the full state; finds pointers and usage                               |
| `extension/vz.hpp`                         | C++: what the rewritten code calls to report a step, and how a value (vector, map, node, ...) is written down                                                     |
| `extension/vendor/pyodide/`                | Pyodide 314.0.7 (MPL-2.0), unchanged; see its README                                                                                                              |
| `extension/vendor/tree-sitter/`            | tree-sitter 0.27.2 and its C++ grammar (MIT), unchanged; see its README                                                                                           |
| `extension/vendor/clang/`                  | Clang for WebAssembly (the YoWASP build of LLVM 22): copied in by `npm run vendor:clang`, not in git; see its README                                              |
| `extension/vendor/sval/`                   | Sval 0.6.12 (MIT), with three fixes to its `try` / `finally` and destructuring; see its README                                                                    |
| `test/`                                    | The TypeScript tests (below), run natively by Node 22                                                                                                             |

## Development

`npm install` once, then:

| Command                | What it does                                                                                                                                                                                                                                                                                                                                           |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `npm run compile`      | Compiles `src/*.ts` into `extension/*.js` (and `.d.ts` declarations for tests), bundles the page (`src/ui`, React + Kumo) into `extension/panel.js` and `web.js` with esbuild, and builds `extension/style.css` with Tailwind                                                                                                                          |
| `npm run dev`          | Rebuilds the engine, the page and its styles on every change and serves the web build at <http://localhost:5173> (`PORT` to change it), reloading it after each rebuild; the extension is `extension/` itself (reload it in `chrome://extensions`)                                                                                                     |
| `npm run format`       | Prettier: rewrites files to the project style (`format:check` only checks)                                                                                                                                                                                                                                                                             |
| `npm run lint`         | ESLint + typescript-eslint: unused variables, `==`, `let` that should be `const`, and other likely bugs                                                                                                                                                                                                                                                |
| `npm run typecheck`    | Compiles `src/` and typechecks both `src/` and `test/` with TypeScript                                                                                                                                                                                                                                                                                 |
| `npm test`             | Compiles `src/` and runs unit tests (`test/*.test.ts`, Node's test runner): the tracers, the call tree, the clean-up, language detection, the manifest, every example (C++ is really compiled, ~45 s)                                                                                                                                                  |
| `npm run test:e2e`     | Compiles `src/` and runs end-to-end tests (`test/*.e2e.ts`): loads the unpacked extension in Chrome and drives the panel, and steps through every example checking each picture is drawn where its data says (`pictures.e2e.ts`: pointers under their cells, links on their nodes, trees' left and right) (needs Chrome; `CHROME_PATH` to point at it) |
| `npm run check`        | format:check, lint, typecheck and the unit tests, in that order                                                                                                                                                                                                                                                                                        |
| `npm run vendor:clang` | Copies the C++ compiler from `node_modules/@yowasp/clang` into `extension/vendor/clang/` (~100 MB, not in git; `build` and `build:site` do it first)                                                                                                                                                                                                   |
| `npm run build`        | Compiles `src/`, vendors Clang, and zips `extension/` into `visualiza.zip`, the Chrome Web Store package                                                                                                                                                                                                                                               |
| `npm run build:site`   | Compiles `src/`, vendors Clang, and builds `_site/`, the web version for GitHub Pages: `extension/` minus the extension-only files, plus `site/`                                                                                                                                                                                                       |
| `npm run build:store`  | Zips `store/` into `visualiza-store-assets.zip`, the listing images                                                                                                                                                                                                                                                                                    |

The bundled libraries (`extension/vendor/`) are left out of formatting, linting and type checks.

### The design system

The page uses [Kumo](https://kumo-ui.com), Cloudflare's design system: its components (Button, Select, Tabs, DropdownMenu, Tooltip,
InputArea, Badge, Banner, Loader, Text) and its semantic colour tokens only (`bg-kumo-base`, `text-kumo-subtle`, `ring-kumo-line`, ...),
which switch between light and dark by themselves (the system's, or the one picked in the header's theme menu, remembered on the device). It follows [Kumo's design rules](https://kumo-ui.com/skill.md): 14px content text
(headings 16px; 13px monospace), sentence-case headings, no letter-spacing, no bold (semibold for headings, medium for emphasis), rings
instead of borders next to shadows, no colour transitions on hover, and inline code at 0.9em. The few 12px labels the pictures' fixed
geometry needs (index numbers under cells, pointer names) are marked `kumo-exception` in `src/styles/visualizer.css`.

[GitHub Actions](.github/workflows) runs `npm run check` on every push and pull request (`ci.yml`), and `pages.yml` publishes `_site/` to GitHub Pages on every push to `main`
(once: **Settings → Pages → Source: GitHub Actions**).

## Release and publish to the Chrome Web Store

The release is built for you: bump `version` in `extension/manifest.json`, then either push a matching tag
(`git tag v0.1.0 && git push origin v0.1.0`) or run the **Release** workflow from the Actions tab. It runs
the checks, builds the package, and attaches two files to a GitHub release:

- `visualiza.zip` — the extension. Upload it as the item in the
  [Chrome Web Store dashboard](https://chrome.google.com/webstore/devconsole).
- `visualiza-store-assets.zip` — the listing images (screenshots, promo tiles). Drop your images into
  `store/` first (see [`store/README.md`](store/README.md) for the sizes the store wants); unzip this and
  upload them in the listing form.

To build the same package locally: `npm run build`.
