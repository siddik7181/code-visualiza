// End to end (npm run test:e2e): C++ in the unpacked extension, in a real Chrome, under the extension's CSP (no eval, no network):
// the parser's grammar and Clang both load, a program is compiled and run, and the panel shows it. Needs Chrome (CHROME_PATH, or the
// usual macOS place) and the compiler in the extension (`npm run vendor:clang`; run here if it isn't). Without Chrome, skipped.
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { EXAMPLES } from "../extension/examples.js";

const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const EXTENSION = `${ROOT}extension`;

/** @type {import("puppeteer-core").Browser} */
let browser;
let id = "";
const errors = [];

/** @param {import("puppeteer-core").Page} page */
const idle = (page) =>
  page.waitForFunction(
    () =>
      (!document.querySelector(".vz-run:disabled") && document.querySelector(".vz-count")?.textContent.includes("/")) ||
      document.querySelector(".vz-status.err")?.textContent,
    { timeout: 120_000 }, // (the first C++ run loads the compiler)
  );
const openPanel = async () => {
  const page = await browser.newPage();
  page.on("pageerror", (e) => errors.push(String(e)));
  await page.setViewport({ width: 420, height: 900 });
  await page.goto(`chrome-extension://${id}/panel.html`);
  await idle(page);
  return page;
};
/** @param {import("puppeteer-core").Page} page */
const state = async (page) => ({
  lang: await page.$eval("select.vz-lang", (e) => e.value),
  status: await page.$eval(".vz-status", (e) => e.textContent),
  count: await page.$eval(".vz-count", (e) => e.textContent),
  out: await page.$eval(".vz-out", (e) => e.textContent),
  input: await page.$eval("textarea.vz-input", (e) => e.value),
});

describe("C++ in the extension in Chrome", { skip: !existsSync(CHROME) && `no Chrome at ${CHROME} (set CHROME_PATH)` }, () => {
  before(async () => {
    if (!existsSync(`${EXTENSION}/vendor/clang/bundle.js`)) execSync("npm run vendor:clang", { cwd: ROOT, stdio: "ignore" });
    browser = await puppeteer.launch({ executablePath: CHROME, headless: true, pipe: true, enableExtensions: true });
    id = await browser.installExtension(EXTENSION);
  });
  after(async () => {
    await browser?.close();
    assert.deepEqual(errors, [], "the panel threw");
  });

  test("a C++ example is compiled and replayed: the grammar and Clang load under the extension's CSP", async () => {
    const page = await openPanel();
    await page.select("#examples", String(EXAMPLES.findIndex((e) => e.lang === "cpp" && e.title === "Reverse a linked list")));
    await idle(page);
    const v = await state(page);
    assert.deepEqual([v.lang, v.status], ["cpp", ""]);
    assert.match(v.count, /^1 \/ \d+$/);
    assert.equal(v.input, "Solution().reverseList(linked({1, 2, 3, 4}))");
    await page.keyboard.press("End");
    assert.match((await state(page)).out, /Result/);
    // step 15 of 21: the loop has turned the first links round; the panel draws the nodes, their links, and says it in words
    await page.keyboard.press("Home");
    for (let i = 0; i < 14; i++) await page.keyboard.press("ArrowRight");
    assert.equal(await page.$$eval(".vz-structs .vz-nodes .vz-node", (ns) => ns.length), 4);
    assert.ok((await page.$$(".vz-structs .vz-links .vz-link")).length >= 2, "the nodes aren't linked");
    assert.match(await page.$eval(".vz-caption", (e) => e.textContent), /prev is now ListNode\(3\)/);
    await page.close();
  });

  test("C++ sent from the menu is told from the other languages and run, with a call suggested", async () => {
    const page = await openPanel();
    const code = "int add(int a, int b) {\n    return a + b;\n}";
    await page.evaluate((code) => chrome.storage.session.set({ pending: { code, at: Date.now() } }), code);
    await page.waitForFunction(() => /** @type {HTMLTextAreaElement} */ (document.querySelector(".vz-editor")).value.startsWith("int add"));
    await idle(page);
    await page.keyboard.press("End");
    const v = await state(page);
    assert.equal(v.lang, "cpp");
    assert.equal(v.input, "int a = 3;\nint b = 3;\nadd(a, b)");
    assert.match(v.out, /Result 6/);
    await page.close();
  });

  test("a compile error is said in the panel, with its line", async () => {
    const page = await openPanel();
    await page.select("select.vz-lang", "cpp");
    if (await page.$("button.vz-edit:not([hidden])")) await page.click("button.vz-edit");
    await page.$eval("textarea.vz-editor", (e, v) => (e.value = v), "int main() {\n    int x = ;\n    return x;\n}");
    await page.$eval("textarea.vz-input", (e) => (e.value = ""));
    await page.click(".vz-run");
    await idle(page);
    assert.match((await state(page)).status, /^line 2: expected expression/);
    await page.close();
  });
});
