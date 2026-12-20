# AGENTS.md

For any coding agent that works in this repository. The details are in [CLAUDE.md](CLAUDE.md) (Japanese; the rules and the progress list) and
[documents/DECISIONS.md](documents/DECISIONS.md) (choices and reasons, D1 to D13). The format is in [documents/SPEC.md](documents/SPEC.md) (English).

## What this is
An experiment, input for the EqualTiles spec by Kenji Yoshida: one EqualTiles bundle in one `.equat` file with the PMTiles v3 structure.
Not a separate standard. Do not write it as one. Do not criticize other projects.

## Rules that matter most
- The spec is the source of truth: change `documents/SPEC.md` first, then the code. If it disagrees with the EqualTiles SPEC, the EqualTiles SPEC wins; write it in DECISIONS.
- Work on a branch, open a PR. Merge only when hfu says so in chat. Commit author email: `18297+hfu@users.noreply.github.com` (never the form without the number).
- Outside this repository (other repositories, social media, mail, npm, uploads of data): only what hfu named and confirmed. Never touch login or credentials.
  Drafts go to `documents/notes/`.
- License: CC0-1.0 for code and documents; `fixtures/` data keeps its own license (`fixtures/ATTRIBUTION.md`). Do not copy text or code from EqualTiles (CC BY 4.0 / MIT),
  healpy or HEALPix C++ (GPL), or other people's code. If you are about to, stop and write it in DECISIONS.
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
- The pinned maplibre-gl-equaltiles ignores `lat` and reads tiles as geodetic (D13). The demos patch a copy of it at build time (`scripts/build-docs.mjs`, `demo/authalic.ts`, D14), so call `setGridLatitude(archive.latitude)` before drawing. One mode per page.
- Site look follows dwg7/dorayaki `docs/` (`demo/site.css`). Demo data moves to Source Cooperative step by step; the copies in `docs/data/` are deleted on or after 2026-12-27 (D14), once the demos read from Source Cooperative.
- `bake` keeps all source tiles of one order in memory; `pack` memory is not constant (D10, D11).
- Features that cross a face edge keep only the part on the face of the first vertex.
