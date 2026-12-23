# PR draft: bake --max-z and --split-order

Status: draft, not pushed. Written by the mix session (dwg7/mix#115), 2026-12-23.

## Why

mix bakes the GSI bvmap (z4 to z16) with source zoom = min(order + 3, 16), A cut, GRS80.
A bake of Hokkaido, orders 1 to 14, died in order 11 with `JavaScript heap out of memory`
(heap cap 6144 MB, max RSS 5.22 GB, 4671 s). `bake` holds all source tiles of one order.

## Changes

1. `--max-z N`: source zoom = min(order + zOffset, N). Needed because bvmap stops at z16.
2. `--split-order P`: for orders above P, the cells of one order are baked in chunks, one chunk per order-P ancestor
   (nested index: ancestor = npix >> 2 * (order - P)). One chunk is held in memory at a time.
   Orders at or below P are one chunk. Each chunk reads one source tile of margin on every side, so the tiles of a chunk edge
   are read twice. The output is one `.equat`, as before.
3. `Math.min(...xs)` and `Math.max(...xs)` over the tile list (RangeError past about 100 000 tiles) are plain loops.
4. Layers inside a tile and in `index.json` are sorted by name. Before, the order was the first appearance, which depends on
   the chunking. Tiles of old bundles are not rewritten.
5. `--max-z`, `--split-order` and `--ellipsoid` are in the usage text.

## Evidence

- Test `max-z and split-order` (test/bake.test.ts): synthetic source, orders 11 and 12, `--z-offset 3 --max-z 12`;
  the source is never asked for z above 12; the split bake (more than one chunk) equals the whole bake tile by tile.
  All 42 tests pass, `npm run typecheck` passes.
- Real data, Sapporo box 141.30,43.03 to 141.40,43.10, orders 10 to 14, from the bvmap tile server: whole and split
  (`--split-order 11`) give 667 tiles; `equat verify split.equat --against <unpacked whole>` says OK.
- Real data on slate, GSI `optimal_bvmap-v1.pmtiles` read from a local file, box 141.20,42.95 to 141.50,43.15, orders 9 to 14,
  node heap cap 1200 MB:

| Run | Result | Max RSS | Time | Tiles read, orders 12 to 14 |
|---|---|---|---|---|
| whole | out of memory | - | stopped at 11.6 s | - |
| `--split-order 9` (10 chunks) | done | 1.45 GB | 38 s | 10 814 |
| `--split-order 11` (76 chunks) | done | 1.35 GB | 54 s | 20 492 |

  Without the cap (6144 MB) whole and split use 4.4 GB for this box; the cap changes the outcome, not the work.
  So the split must be judged under a cap.
- Same source, same box, whole bake: 4.38 GB max RSS, 27.8 s.

## Not done

- No parallel chunks. No resume after a crash. No bake-verify per chunk. No pruning change.
- The gzip OS byte and `made` are not normalised here.
- No Hokkaido or Japan run with the split yet.
