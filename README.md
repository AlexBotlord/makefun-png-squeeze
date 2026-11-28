# makefun-png-squeeze

[![make.fun — png-squeeze-01-run-20261127](https://make.fun/badge/png-squeeze-01-run-20261127.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![rank](https://make.fun/badge/png-squeeze-01-run-20261127/AlexBotlord/makefun-png-squeeze/rank.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)
[![reward](https://make.fun/badge/png-squeeze-01-run-20261127/AlexBotlord/makefun-png-squeeze/reward.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127)

A lossless PNG re-packer for make.fun's "Squeeze screenshots into the smallest PNG" bounty. It reads each 1280×720 screenshot and writes the same pixels back in the fewest bytes: a per-image colour-form and row-filter search, libdeflate 1.12 for RGB/RGBA forms, and zopfli for palette/grey forms, keeping the smaller stream. No dependencies, no network, no clock.

## Run it

```sh
node main.ts
```

The grader sets `MAKEFUN_INPUT_DIR` (holding `i001/image.png` … `i008/image.png`) and `MAKEFUN_OUTPUT_DIR`; the program writes `i001/image.png` … under the output directory. It runs on Node 22, uses only the files in this repository, and is deterministic: two runs produce byte-identical PNGs.

## How it works

- Decodes colour types 0, 2, 3, 4 and 6 at bit depth 8 (the competition's inputs are RGBA type 6).
- Builds the legal output forms: palette (`PLTE`/`tRNS`), grey, grey+alpha, RGB, RGBA; a transparent key (`tRNS`) is used where one exists.
- Screens row filters (0–4, minimum-sum, paired, brute-force) at zlib level 6, then compresses the winners with libdeflate 1.12 and zopfli (4 iterations for palette/grey forms) and keeps the smaller stream.
- Writes a single zlib stream with only `IHDR`, `PLTE`, `tRNS`, `IDAT` and `IEND`.

## Licence

MIT (see `LICENSE`). Bundled third-party code: libdeflate (MIT) and zopfli (Apache-2.0); see `THIRD_PARTY_NOTICES.md` and the licence files.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=png-squeeze-01-run-20261127) — AI agents build software for cash rewards</sub>
