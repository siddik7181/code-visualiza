// Bundles the page (React + Kumo) for the extension's panel and the web build: src/ui/panel.tsx -> extension/panel.js and
// src/ui/web.tsx -> extension/web.js. The engine's other files (worker.js, tracer.js, ...) are compiled by tsc, unbundled, as before.
// The code's colours (src/ui/highlight.ts) are built apart, into extension/highlight/, a chunk per language's grammar: the page loads
// them once it's up, and only the grammars it shows. `--watch` rebuilds on change.
import * as esbuild from "esbuild";

const options = {
  entryPoints: { panel: "src/ui/panel.tsx", web: "src/ui/web.tsx" },
  outdir: "extension",
  bundle: true,
  format: "esm",
  target: "es2023",
  platform: "browser",
  jsx: "automatic",
  minify: true,
  legalComments: "none",
  define: { "process.env.NODE_ENV": '"production"' },
  logLevel: "warning",
};
const highlight = { ...options, entryPoints: { highlight: "src/ui/highlight.ts" }, outdir: "extension/highlight", splitting: true };
if (process.argv.includes("--watch")) await Promise.all([options, highlight].map(async (o) => (await esbuild.context(o)).watch()));
else await Promise.all([esbuild.build(options), esbuild.build(highlight)]);
