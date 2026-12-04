import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";

export default tseslint.config(
  { ignores: ["node_modules/", "extension/", "_site/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { ecmaVersion: "latest", sourceType: "module" },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", caughtErrors: "none" }],
      "@typescript-eslint/no-explicit-any": "off",
      "no-empty": ["error", { allowEmptyCatch: true }],
      eqeqeq: ["error", "always", { null: "ignore" }],
      "prefer-const": "error",
    },
  },
  // the panel (and selection.ts, which runs in the page): a browser, plus the extension APIs (chrome.*)
  { files: ["src/*.ts", "src/ui/*.ts", "src/ui/*.tsx"], languageOptions: { globals: { ...globals.browser, ...globals.webextensions } } },
  // the web build's entry (GitHub Pages): a browser, no extension APIs
  { files: ["src/ui/web.tsx"], languageOptions: { globals: globals.browser } },
  // the background service worker, and the Python worker
  { files: ["src/background.ts"], languageOptions: { globals: { ...globals.serviceworker, ...globals.webextensions } } },
  { files: ["src/worker.ts"], languageOptions: { globals: globals.worker } },
  // tests run in Node; the e2e tests' page.evaluate() callbacks run in the panel or a page
  { files: ["test/*.ts"], languageOptions: { globals: { ...globals.node, ...globals.browser, ...globals.webextensions } } },
  { files: ["eslint.config.js", "scripts/*.mjs"], languageOptions: { globals: globals.node } },
);
