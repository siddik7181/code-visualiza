// `npm run dev`: rebuilds everything on change (the engine with tsc, the page with esbuild, the styles with Tailwind) and serves the web
// build at http://localhost:5173 (PORT to change it), reloading the page after each rebuild. It serves site/index.html with the files of
// extension/ next to it, the way _site/ is laid out (npm run build:site). The extension is extension/ itself: after a change, reload it in
// chrome://extensions.
import { spawn } from "node:child_process";
import { createReadStream, existsSync, readFileSync, statSync, watch } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PORT = Number(process.env.PORT) || 5173;
// what Pages sends: module workers need a JavaScript type on .mjs, and wasm streaming needs application/wasm
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".zip": "application/zip",
  ".json": "application/json",
  ".py": "text/x-python",
  ".hpp": "text/plain",
};

// the watchers
const bin = (name) => join(ROOT, "node_modules", ".bin", name);
const jobs = [
  [bin("tsc"), ["-p", "tsconfig.build.json", "--watch", "--preserveWatchOutput"]],
  [process.execPath, ["scripts/build-ui.mjs", "--watch"]],
  [bin("tailwindcss"), ["-i", "src/styles/app.css", "-o", "extension/style.css", "--watch=always"]],
].map(([cmd, args]) => spawn(cmd, args, { cwd: ROOT, stdio: ["ignore", "inherit", "inherit"] }));
const stop = () => {
  jobs.forEach((j) => j.kill());
  process.exit();
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

// a rebuild (anything written to extension/) reloads the open pages, once the writes settle
const pages = new Set();
let settle = null;
watch(join(ROOT, "extension"), (_, file) => {
  if (!/\.(js|css|html)$/.test(String(file))) return;
  clearTimeout(settle);
  settle = setTimeout(() => pages.forEach((res) => res.write("data: reload\n\n")), 250);
});
const RELOAD = `<script type="module">new EventSource("/__reload").onmessage = () => location.reload();</script>`;

const DIRS = [join(ROOT, "site"), join(ROOT, "extension")];
createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
  if (path === "/__reload") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" }).write(":\n\n");
    pages.add(res);
    req.on("close", () => pages.delete(res));
    return;
  }
  const rel = path === "/" ? "index.html" : path.slice(1);
  const file = DIRS.map((d) => [d, normalize(join(d, rel))]).find(
    ([d, f]) => f.startsWith(d + sep) && existsSync(f) && statSync(f).isFile(),
  )?.[1];
  if (!file) return res.writeHead(404).end("Not found");
  const head = { "content-type": TYPES[extname(file)] || "application/octet-stream", "cache-control": "no-store" };
  if (file === join(DIRS[0], "index.html"))
    return res.writeHead(200, head).end(readFileSync(file, "utf8").replace("</body>", `${RELOAD}</body>`));
  res.writeHead(200, head);
  createReadStream(file).pipe(res);
}).listen(PORT, "127.0.0.1", () => {
  console.log(`\nVisualiza dev server: http://localhost:${PORT}/ (reloads after each rebuild)`);
  if (!existsSync(join(ROOT, "extension/vendor/clang/bundle.js"))) console.log("C++ needs its compiler: npm run vendor:clang");
});
