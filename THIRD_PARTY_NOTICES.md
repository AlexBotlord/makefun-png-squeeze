# Third-party notices

This repository bundles the following third-party code, unmodified except where noted:

- **libdeflate** — MIT License. Copyright 2016 Eric Biggers. The WebAssembly build is compiled from libdeflate 1.12 and is used through the wrapper `libdeflate.js`; the module is `libdeflate.mjs`. Licence: `LICENSE-libdeflate.txt`.
- **zopfli** — Apache License 2.0. Copyright 2011 Google Inc. The WebAssembly build is `zopfli-wasm.json` and the patched Emscripten glue is `zopfli.cjs`; `zopfli-wrapper.cjs` exposes it as a promise-based `zlib` call. Licence: `LICENSE-zopfli.md`.

The entry's own code (`main.ts`) is MIT-licensed; see `LICENSE`.
