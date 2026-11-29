# vendor/clang

Clang and LLD built for WebAssembly (the [YoWASP](https://yowasp.github.io/) build of LLVM 22, from the npm package
[`@yowasp/clang`](https://www.npmjs.com/package/@yowasp/clang), which declares ISC; LLVM itself is Apache-2.0 with LLVM exceptions, and the
C++ library inside `llvm-resources.tar` is libc++ for WASI, with wasi-libc: Apache-2.0 with LLVM exceptions, Apache-2.0 and MIT). The npm package ships no license
texts, so the upstream ones are here: `LICENSE-LLVM.txt` (LLVM, libc++), `LICENSE-wasi-libc.txt` and `LICENSE-wasi-libc-MIT.txt`, and `LICENSE-yowasp-clang.txt` (the YoWASP
repository's own: Apache-2.0, while the npm package's metadata says ISC: the two disagree, so check which applies before publishing). `tracer-cpp.js` compiles C++ with it, in the extension, offline, and runs the
result: that is how C++ is visualized. It is loaded on the first C++ run only.

It is ~100 MB, so it is not in git: `npm install` fetches it (the version is pinned in `package.json`, its hash in `package-lock.json`) and
`npm run vendor:clang` copies it here (`npm run build` and `npm run build:site` do that first). Until then Python and JavaScript work as usual and
a C++ run says the compiler isn't here.

What is copied (`node_modules/@yowasp/clang/gen/`): `bundle.js`, `llvm.core.wasm` (71 MB), `llvm.core2..4.wasm`, `llvm-resources.tar` (28 MB: the
C++ headers and libraries). `bundle.d.ts` is ours (the types the importing code needs, so it type-checks without the files).
