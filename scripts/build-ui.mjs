// Bundles the page (React + Kumo) for the extension's panel and the web build: src/ui/panel.tsx -> extension/panel.js and
// src/ui/web.tsx -> extension/web.js. The engine's other files (worker.js, tracer.js, ...) are compiled by tsc, unbundled, as before.
// `--watch` rebuilds on change.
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
if (process.argv.includes("--watch")) await (await esbuild.context(options)).watch();
else await esbuild.build(options);
