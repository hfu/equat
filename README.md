# equat

**An experiment: pack one EqualTiles bundle into a single file.**

Pronounced "equate" (/ɪˈkweɪt/, エクエート), short for *equate* — not "equat" as in *aquat*. The name is about making tiles equal: one EqualTiles bundle, one file.

EqualTiles (HEALPix equal-area tiles, by Kenji Yoshida) is distributed today as `index.json` plus up to
12 PMTiles files, one per HEALPix face. This repository tries a single-file form, `.equat`, that keeps the
PMTiles v3 file structure. It is made to give input to the EqualTiles specification, which belongs to Kenji Yoshida.
It is not a separate standard, and everything here may change.

- Spec draft: [documents/SPEC.md](documents/SPEC.md)
- How it fits the EqualTiles specification, rule by rule, and what is missing: [documents/INTEROP.md](documents/INTEROP.md)
- Decisions and reasons: [documents/DECISIONS.md](documents/DECISIONS.md)

## What works now

- `@equat/core`: header, TileID conversion, directory encoding
- `@equat/writer`: the `equat` command: `pack`, `unpack`, `verify`, `show`
- `@equat/reader`: `open(url | path | File)`, `getTile(face, order, ix, iy)`, `getIndex()`
- Tests with a small real bundle (face 10 of `equaltiles-osm-mlt`, 8,991 tiles)
- `pack` and `verify` also read bundles with `parts` (a large face split into `face{f}-{P}-{ix}-{iy}.pmtiles`,
  ET SPEC sections 6 and 7). `unpack` writes one file per face, without `parts`.

- `@equat/maplibre`: a thin bridge to [maplibre-gl-equaltiles](https://github.com/yuiseki/maplibre-gl-equaltiles) (MIT)
- `docs/`: a demo that shows the `.equat` file and the 12-file form side by side (Mercator and globe).
  Build it with `npm run docs`, serve it with `node scripts/serve.mjs docs` (the server must support HTTP Range).

- `@equat/bake`: `equat bake` makes a `.equat` file of MLT tiles from Web Mercator vector tiles (a PMTiles file or a `{z}/{x}/{y}` URL; MVT or MLT),
  at Order = Z - 2. Features cut at source tile edges are stitched first. Buildings are not cut again: each goes whole to the tile of its centroid (ET SPEC section 5). `equat bake-verify` checks the result (see D11).
  Known gaps: long edges over latitude 41.94 degrees and in low orders, and features over a face edge (I1 and I3 in INTEROP.md).

- `docs/sapporo.html`: a baked `.equat` (Sapporo station area, about 2 MB, read from Source Cooperative) drawn on one map.

Measurements are in `documents/notes/stage4-measurements.md`. A draft note for Kenji Yoshida is in `documents/notes/proposal-to-kenji.md` (not sent). `pack`, `unpack` and `verify` use temp files and an external sort, so memory use grows slowly with bundle size (see `documents/DECISIONS.md`, D10). Options: `--tmp-dir`, `--memory <MiB>`.

## Which bundles

`pack`, `unpack` and `verify` copy tiles as they are, so any EqualTiles bundle can be packed: vector, elevation, images, and
those of the Moon and the planets. Before you draw a tile, look at `kind`, `lat` and `ellipsoid` in `getIndex()`: skip a
`kind` you do not know, and do not put files of two bodies or two latitude types on one map. The reader does not check `kind` for
you yet. After `unpack`, the catalog of an elevation or image bundle has an `extent` that should not be there (I4 in INTEROP.md).

## Use

```bash
npm install
npm run build
node packages/writer/dist/cli.js pack fixtures/osm-mlt-tahiti/bundle -o out.equat
node packages/writer/dist/cli.js show out.equat
node packages/writer/dist/cli.js verify out.equat --against fixtures/osm-mlt-tahiti/bundle
node packages/writer/dist/cli.js unpack out.equat -o unpacked/
npm test

# bake an area (needs network; --cache keeps the source tiles)
node packages/writer/dist/cli.js bake 'https://stars.optgeo.org/bvmap-koicha/{z}/{x}/{y}' -o sapporo.equat \
  --bbox 141.28925,43.02363,141.41235,43.11357 --orders 11-14 --source-format mlt --cache .cache/koicha --stats sapporo-stats.json
node packages/writer/dist/cli.js bake-verify sapporo.equat --stats sapporo-stats.json
```

A source zoom that the source does not have is an error, and so is an order for which it gives no tile. A source layer with an extent over 65536 is scaled to 4096, with a warning (`rescaledExtent` in the stats).
`bake-verify` fails when the orders or the tile count of the directory, header and metadata do not agree.
With the same input, options, version and `SOURCE_DATE_EPOCH` (the `made` time, in seconds), `bake` writes the same file.
Another split (`--split-order`, `--chunk-tiles`) may still change a few tiles: polygons with the same properties are joined where they meet at source tile edges.

```ts
import { open } from "@equat/reader";
const archive = await open("https://example.org/bundle.equat"); // or a local path in Node
console.log(archive.getIndex(), archive.warnings);
const tile = await archive.getTile(10, 8, 12, 34); // stored bytes; { decompress: true } to unzip
```

A PMTiles reader fails on a `.equat` file with "Wrong magic number". This is on purpose:
a Web Mercator reader would place the tiles wrongly.

## Licenses

- Code and documents: [CC0-1.0](LICENSE).
- `fixtures/`: the data is © OpenStreetMap contributors (ODbL). See [fixtures/ATTRIBUTION.md](fixtures/ATTRIBUTION.md).
  CC0 applies to code and documents, not to the data in `fixtures/`.
- Dependency: [pmtiles](https://github.com/protomaps/PMTiles) (BSD-3-Clause).
- `docs/demo.js` contains maplibre-gl-equaltiles (MIT) and other libraries; see `docs/THIRD_PARTY_NOTICES.md`.

## Acknowledgments

The file structure of equat is based on PMTiles v3 (Protomaps). Tile coordinates follow the EqualTiles
specification (Kenji Yoshida).
