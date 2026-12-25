# AGENTS.md

For any coding agent that works in this repository. The details are in [CLAUDE.md](CLAUDE.md) (Japanese; the rules and the progress list) and
[documents/DECISIONS.md](documents/DECISIONS.md) (choices and reasons). The format is in [documents/SPEC.md](documents/SPEC.md) (English). [documents/INTEROP.md](documents/INTEROP.md) compares it with the EqualTiles SPEC
rule by rule; the plan for the gaps is in [documents/notes/interop-plan-2026-12-25.md](documents/notes/interop-plan-2026-12-25.md).

## What this is
An experiment, input for the EqualTiles spec by Kenji Yoshida: one EqualTiles bundle in one `.equat` file with the PMTiles v3 structure.
Not a separate standard. Do not write it as one. Do not criticize other projects.

## Rules that matter most
- The spec is the source of truth: change `documents/SPEC.md` first, then the code. If it disagrees with the EqualTiles SPEC, the EqualTiles SPEC wins; write it in DECISIONS.
- When you change how a rule of the EqualTiles SPEC is met, or follow a newer commit of it, update INTEROP.md in the same PR.
- Every new bundle must pass `equat check` before it is published, whatever tool made it. Make new bundles with cosmotiler where possible, else with `equat bake` (D33).
- Work on a branch and open a PR. Agents review and merge, their own PRs too (D19): read the diff again, run the tests, write on the PR what was and was not checked, and check `main` and the site after. PRs from other people need hfu. So do publishing, replacing or deleting data, force pushes and changes of settings or permissions. Commit author email: `18297+hfu@users.noreply.github.com` (never the form without the number).
- Outside this repository (other repositories, social media, mail, npm, uploads of data): only what hfu named and confirmed. Never touch login or credentials.
  Drafts go to `documents/notes/`.
- License: CC0-1.0 for code and documents; `fixtures/` data keeps its own license (`fixtures/ATTRIBUTION.md`). Do not copy text or code from EqualTiles (CC BY 4.0 / MIT),
  healpy or HEALPix C++ (GPL), or other people's code. If you are about to, stop and write it in DECISIONS.
- Check the license of a repository before you read its code. Do not read GPL or AGPL code unless hfu asks for it, and never use it as a source for work here or for a contribution to another project. In a contribution, say where the code came from.
- Treat plans as claims. Check the real state before acting. Put measurements and evidence in the PR.
- Prefer the smallest working demo first; optimize afterwards (hfu's way).
- Documents: Simple English, short. DECISIONS and notes may be Japanese.

## Commands
```bash
npm install && npm run build && npm test
npm run docs                       # builds docs/ (demo pages)
node scripts/serve.mjs docs 8123   # static server with HTTP Range
node packages/writer/dist/cli.js   # pack, unpack, verify, show, bake, bake-verify
```

## Layout
`packages/core` (header, TileID, directories), `reader`, `writer` (pack, unpack, verify, bake CLI), `bake` (Web Mercator to `.equat`), `maplibre` (bridge),
`demo/` (sources), `docs/` (built demo), `fixtures/`, `scripts/` (docs build, measurements), `test/`, `documents/`.

## Known limits (see DECISIONS)
- The pinned maplibre-gl-equaltiles (`scripts/fetch-plugin.sh`) reads `lat` and `ellipsoid` per bundle. Set `wholeFeatures: true` for files whose buildings are stored whole (D15).
- Site look follows dwg7/dorayaki `docs/` (`demo/site.css`). The demos read their `.equat` files from Source Cooperative; `docs/data/` holds no `.equat` copy (D14).
- `bake` keeps all source tiles of one order in memory unless a split is set: `--split-order P` (cells under one order-P cell at a time) or `--chunk-tiles N [--chunk-bytes MiB]` (a budget of source tiles, and of source bytes, per chunk; use this for dense places). A single box is streamed, so a country-size box no longer needs one Set of all cells. A building that goes on past a chunk's read area makes `bake` read further tiles until it is complete (D17). `pack` memory is not constant (D10, D11).
- The same input, options, version and `SOURCE_DATE_EPOCH` give the same file. Another chunking can still change some tiles: polygons with the same properties are joined where they meet at source tile boundaries, as far as tiles were read (D17).
- On macOS a very long bake may not exit after its last line (`stats -> ...`); the output is complete then, and the process can be stopped. `bake` reads local files without the thread pool to avoid this (D31).
- Every bundle is on the authalic latitude. `pack` and `bake` refuse anything else; older files on the geodetic latitude can only be looked at and unpacked (D32).
- Features that cross a face edge are cut on every face, but the cut points on the two sides may be one unit apart.
