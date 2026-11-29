# vendor/tree-sitter

[tree-sitter](https://tree-sitter.github.io) (MIT, see `LICENSE`) with the C++ grammar [tree-sitter-cpp](https://github.com/tree-sitter/tree-sitter-cpp)
(MIT, see `LICENSE-tree-sitter-cpp`), used by `cpp-instrument.js` to read C++ code: where the statements, functions, classes and variables are.
Extensions may not load code from the network, so it ships here. Files are copied unchanged from the npm packages:

```
npm pack web-tree-sitter@0.27.2 tree-sitter-cpp@0.23.4
tar xzf web-tree-sitter-0.27.2.tgz && mv package ts && tar xzf tree-sitter-cpp-0.23.4.tgz && mv package cpp
cp ts/{web-tree-sitter.js,web-tree-sitter.wasm,LICENSE} extension/vendor/tree-sitter/
cp ts/web-tree-sitter.d.ts extension/vendor/tree-sitter/web-tree-sitter.types.d.ts   # its types; web-tree-sitter.d.ts here is ours (see it)
cp cpp/tree-sitter-cpp.wasm extension/vendor/tree-sitter/
cp cpp/LICENSE extension/vendor/tree-sitter/LICENSE-tree-sitter-cpp
```

`web-tree-sitter.js` has two `eval` calls; they are in its dynamic linker and run only for a grammar that carries `EM_ASM` / `EM_JS` code,
which tree-sitter-cpp does not (the extension's CSP forbids `eval`; `test/cpp.e2e.mjs` loads the grammar inside the extension to prove it).
