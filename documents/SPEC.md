# equat: EqualTiles Package, version 0.1 (draft)

This text is released under CC0-1.0.

> **Status.** This is an experiment made to give input to the EqualTiles specification, which belongs to
> Kenji Yoshida. It is not a separate standard. Names, numbers and rules here may change or be dropped.

equat packs the tiles of one EqualTiles bundle into **one file** (extension `.equat`).
The file layout follows PMTiles v3 (Protomaps). Tile coordinates and tile contents follow the
EqualTiles specification (called "ET SPEC" below; section numbers refer to its 0.1 draft, as of commit `0d4c923`, 2026-12-25).
This document does not change what is inside a tile. Where the two disagree, ET SPEC is right.

[INTEROP.md](INTEROP.md) lists every rule of ET SPEC, where it is met here, and what the code of this repository
does not do yet.

Words "must", "should" and "may" have their usual meaning.

## 1. Overview

A file has five parts, in this order, as in PMTiles v3 section 2:

1. header (144 bytes)
2. root directory (compressed)
3. JSON metadata (compressed)
4. leaf directories (optional, each compressed)
5. tile data

The header and the root directory must fit in the first 16,384 bytes. So the compressed root directory
is at most 16,240 bytes. A reader can open most files with one range request for the first 16,384 bytes. A large
catalog needs a second request for the metadata (that of `equaltiles-dem` is about 57 KB compressed).

One file holds one bundle: all faces, all orders of that bundle.

## 2. Header

144 bytes, little endian.

| Offset | Size | Field | Notes |
|---|---|---|---|
| 0x00 | 5 | magic | ASCII `equat` (65 71 75 61 74) |
| 0x05 | 2 | zero | `00 00`. Keeps the position of PMTiles' 7-byte magic field |
| 0x07 | 1 | version | `1` |
| 0x08 | 8 | root directory offset | uint64 |
| 0x10 | 8 | root directory length | |
| 0x18 | 8 | metadata offset | |
| 0x20 | 8 | metadata length | |
| 0x28 | 8 | leaf directories offset | |
| 0x30 | 8 | leaf directories length | 0 if none |
| 0x38 | 8 | tile data offset | |
| 0x40 | 8 | tile data length | |
| 0x48 | 8 | addressed tiles | number of tiles that can be looked up (runs expanded) |
| 0x50 | 8 | tile entries | number of directory entries that point to tile data |
| 0x58 | 8 | tile contents | number of distinct stored tile blobs |
| 0x60 | 1 | clustered | 1 or 0, as in PMTiles v3 |
| 0x61 | 1 | internal compression | PMTiles v3 values: 0 unknown, 1 none, 2 gzip, 3 brotli, 4 zstd |
| 0x62 | 1 | tile compression | same values |
| 0x63 | 1 | tile type | PMTiles v3 values: 0 unknown, 1 MVT, 2 PNG, 3 JPEG, 4 WebP, 5 AVIF, 6 MLT. It does not say what the bundle is: see `kind` in section 5 |
| 0x64 | 1 | MinOrder | lowest Norder with tiles |
| 0x65 | 1 | MaxOrder | highest Norder with tiles |
| 0x66 | 16 | bounds | min lon, min lat, max lon, max lat; int32, degrees × 10^7 |
| 0x76 | 1 | center Norder | |
| 0x77 | 8 | center | lon, lat; int32, degrees × 10^7 |
| 0x7F | 2 | face mask | uint16. Bit f (0..11) is set if face f has at least one tile |
| 0x81 | 15 | reserved | must be written as 0 |

Reasons for some choices:

- The magic number differs from PMTiles on purpose. A PMTiles reader assumes Web Mercator
  and would open the file and place everything wrongly (ET SPEC section 6, last item). With this magic it
  fails at once with a clear error.
- Every field up to 0x7E sits at the same offset as in PMTiles v3, with Norder in place of zoom.
  A tool that reads PMTiles v3 header bytes (not the magic) can read the first 127 bytes of an equat file.
- `bounds` is the extent of the data. A writer that cannot compute it writes the whole world
  (-180, -90, 180, 90). The face mask is the reliable hint of where data may be.

Readers:

- A reader must refuse a file whose magic is wrong or whose version it does not know.
- A reader should warn when a reserved byte is not 0 (a newer writer may use it).

## 3. Tile IDs

Tiles are looked up by one integer, the **TileID**, which is the HEALPix UNIQ number minus 4:

```
TileID = (4 * 4^k - 4) + npix          k = Norder, npix = face * 4^k + interleave(ix, iy)
```

`npix`, `ix`, `iy` and `interleave` are the NESTED definitions of ET SPEC section 4: the bits of `ix`
are in the even bit positions and the bits of `iy` in the odd positions.

- Norder 0 has TileIDs 0..11, Norder 1 has 12..59, Norder 2 has 60..251, and so on without gaps.
  In general Norder k starts at `4 * (4^k - 1)`.
- Parent: `floor(UNIQ / 4)` as in HEALPix. In TileIDs: `floor((TileID + 4) / 4) - 4`.
- Norder 24 is the highest allowed. All TileIDs are below 2^53 and are safe in a JavaScript Number.
- Inverse: find k from the range, `npix = TileID - (4 * 4^k - 4)`, `face = floor(npix / 4^k)`,
  and split the rest into `ix` (even bits) and `iy` (odd bits).

Examples:

| face | Norder | ix | iy | TileID |
|---|---|---|---|---|
| 0 | 0 | 0 | 0 | 0 |
| 11 | 0 | 0 | 0 | 11 |
| 0 | 1 | 0 | 0 | 12 |
| 0 | 1 | 1 | 0 | 13 |
| 0 | 1 | 0 | 1 | 14 |
| 11 | 1 | 1 | 1 | 59 |
| 0 | 2 | 0 | 0 | 60 |

Tiles are ordered by TileID, that is by Norder, then face, then Z-order (Morton order) inside a face.
This version does not use Hilbert order inside a face.

## 4. Directories

Encoding, run lengths, leaf directories and the meaning of `clustered` are the same as in PMTiles v3
section 4 (and its appendix A.2), with TileID as defined above. In short:

- A directory is a sorted list of entries `(TileID, offset, length, runLength)`.
- `runLength > 0`: the entry points to tile data; the same blob serves `runLength` consecutive TileIDs.
- `runLength = 0`: the entry points to a leaf directory (offset and length are relative to the leaf
  directories section). A leaf directory holds only tile entries or, in deeper trees, further pointers
  (readers must support at least 3 levels).
- Offsets of tile entries are relative to the tile data section.
- Directories are compressed with the internal compression.

Different tiles, also of different faces, with identical contents may point to the same offset.

A writer should place leaf directory boundaries at face boundaries in deep orders, so that a view that
stays on one face touches few leaf directories. (This version of the reference writer does not do this yet.)

## 5. Metadata

The metadata is a UTF-8 JSON object, compressed with the internal compression. A reader ignores keys that it does not
know; a program that copies a file keeps them.

It has two parts: the **catalog** (ET SPEC section 7, `index.json`) at the top level, and a few keys that equat adds.

### Catalog keys

Every key of `index.json` is copied with its value unchanged, also keys that this document does not name (real
catalogs have `levels`, `units`, `rootOrder`, `orderStep`, `absent` and others). The exceptions:

- `parts` must not be in the metadata. It describes how a bundle is cut into files. A reader must not report a
  `parts` key that it finds.
- `faces` is left out when the source has `parts`: in such a catalog it counts the face archives only.
- `minOrder` and `maxOrder` are written as the tiles have them. A writer warns when the catalog says something else.

`faces`, `tiles`, `bytes`, `minOrder` and `maxOrder` are reference values; the header is the truth. If `faces` is
missing, a reader makes the list from the face mask.

A key may name another file beside `index.json` (`attributionFile` of `equaltiles-dem` does). That file is not in the
`.equat` file. Its text must reach the user in another way when the licence asks for it.

What a reader must know before it uses a tile:

| Key | If missing | Meaning |
|---|---|---|
| `kind` | vector tiles | What the tiles hold (below) |
| `format` | `mvt` for vector tiles | The tile format |
| `encoding`, `width` | | Elevation, images and other payloads |
| `extent` | 4096 | **Vector tiles only** (MVT and MLT geometry). A raster, elevation or surfel bundle has no `extent`, and a writer must not add one |
| `lat` | not an EqualTiles bundle | The grid (below) |
| `ellipsoid` | `WGS84` | The grid (below) |
| `zUnit` | 0.01 | Metres per unit of z in 3D meshes |
| `levels.step` | 1 | Vector tiles: the bundle holds only every `step`-th order (below) |
| `overview` | | Vector tiles: which coarse orders hold only land and water polygons (ET SPEC section 7) |
| `replaces`, `covers` | | How the bundle sits on top of another one |

### Kind

ET SPEC section 7 lists the values: missing (vector tiles), `raster-dem`, `raster`, `surfels`. A reader must skip a
bundle whose `kind` it does not know. It must not guess from `format` or from the tile type of the header: a surfel
bundle has the format `mlt` too, and the published `hpxd` elevation bundles have tile type 0 (unknown).

`pack`, `unpack` and `verify` copy tiles without looking inside, so they work for every `kind`, known or not.

### Orders that are left out

A vector bundle with `"levels": { "step": N }` holds the orders `minOrder`, `minOrder + N`, ... up to `maxOrder`, and no others.
ET SPEC does not describe `levels` yet; this is how the published catalogs use it. A viewer that needs an order between them
uses the next coarser one that is held. A writer that leaves out orders must write `levels.step`, because a reader cannot tell
an order that was left out from a place without data. Elevation bundles say the same with `rootOrder` and `orderStep` (HPXD.md of ET SPEC).

### Latitude and ellipsoid

These keys have the names and values of ET SPEC sections 2 and 7. They are not in the header.

- `lat`: always `"authalic"`. A file without the key, or with another value, does not hold an EqualTiles bundle.
- `ellipsoid`: `"WGS84"`, `"GRS80"`, `"MOON"`, `"MERCURY"`, `"VENUS"` or `"MARS"`. If missing, WGS84.
  The Moon bundles published in December 2026 write `"Moon"`; a reader should compare the name without case.

A reader that meets another value must warn and must not draw the tiles. A writer must not make such a file: `pack` stops with an error.

Files made before 2026-12-25 may have `"lat": "geodetic"` or no `lat`: ET SPEC allowed this at that time. Their tiles are on another grid,
up to about 0.128 degrees (about 14 km) away. A tool may still list, compare and unpack them, with a warning.

Two files may be drawn on one map only when they are of the same body. WGS84 and GRS80 are both the Earth and may be mixed.

`bounds` and `center` of the header are longitude and geodetic latitude in degrees, on that body.

### Keys that equat adds

- `equaltiles` (required): `{ "spec": "0.1", "extent": 4096, "tileY": "up", "healpix": {...}, "archive": {...} }`.
  - `extent`: for vector tiles only (missing in other bundles). `tileY`: always `"up"`, also for rows of raster tiles.
  - `healpix` (optional): the `healpix` section that the source archives share (ET SPEC section 6), without `face`, which comes from
    the TileID. `unpack` writes it back. A key that differs between the archives is left out, with a warning.
  - `archive` (optional): `name`, `type`, `description`, `attribution` and `version` of the first source archive, for `unpack`.
- `vector_layers`, when the tile type is MVT or MLT (as in PMTiles v3 section 5). Those of all archives are merged.
- `attribution`, if the catalog has none but an archive has.

Files without `equaltiles.archive` were written before 2026-12-25 or by `bake`. In them `name`, `type`, `description` and `version` at the top level
come from the archives, not from the catalog.

- `coverage` (written by `bake`): `{ "bboxes": [[w, s, e, n], ...], "emptyCellsWritten": false }`. The boxes (degrees) that
  were baked. Cells inside them that have no tile are empty, not missing, unless the producer says otherwise.

The covered area as an IVOA MOC string may be added in a later version.

## 6. Compression and tile type

- Internal compression applies to directories and metadata. Tile compression applies to every tile.
- Values are those of PMTiles v3 section 3 (see the header table). A reader may support only some of them
  and must report an unsupported one.
- All tiles in one file have the same tile type and the same tile compression.
- The bytes inside a tile follow ET SPEC section 5 unchanged. equat adds no coordinate rule. In particular:
  - Vector tiles: x and y are face coordinates, **y points up**, outer rings are counter-clockwise. MVT and MLT tools that
    expect y down show such a tile upside down.
  - Raster and elevation tiles: row 0 is the south side, columns follow `ix`.
  - A building is whole in one tile, so its coordinates may be outside 0..extent. To draw a tile, also look at the
    buildings of its neighbours.
  - Everything else is cut at the tile edge without a buffer.
  - A straight edge of the source (straight in longitude and latitude) is a curve in face coordinates, and has a corner where it crosses
    |z| = 2/3 (geodetic latitude 41.94 degrees on the authalic grid). ET SPEC asks for added points but gives no limit.
    `bake` adds points until the edge is within half a unit of `extent` of that curve, before rounding.

## 7. Extending the format

- Compatibility is managed by the version byte. A reader must not open a version it does not know.
- New sections may be added in a later version by putting their offset and length into the reserved bytes.
  Version 1 defines none.

## 8. Conversion from and to the 12-file form

In the 12-file form, a tile is `z = Norder, x = ix, y = iy` (ET SPEC section 6).

- **pack**: `index.json`, `face{f}.pmtiles` and, when the catalog has `parts` (ET SPEC sections 6 and 7), every archive
  in `parts.files` become one `.equat` file. Tile bytes are copied as stored and are never recompressed. Identical
  tiles are stored once.
  An archive that has no `healpix` section, or is on another grid, is an error. So is a catalog whose `lat` is not `"authalic"`. A catalog with `attributionFile` but no `attribution` is an error too.
- **unpack**: the reverse. The result must be a bundle that a reader of ET SPEC can use without knowing equat.

What a round trip (pack, then unpack) keeps:

| | Kept? |
|---|---|
| Set of tiles, and the bytes of each tile | yes, exactly |
| Tile type and tile compression | yes |
| Keys of `index.json` | yes, except `faces`, `tiles`, `bytes` (counted again from the new files), a wrong `minOrder` or `maxOrder` (corrected) and `parts` (gone) |
| `healpix` section of the face archives | the meaning must be kept: `extent` and `tileY` for vector tiles; `width`, `col`, `row`, `kind`, `encoding` and other keys for raster and elevation tiles |
| Other metadata of the face archives | `name`, `type`, `description`, `version`, `attribution`: those of the first archive, for all faces. `vector_layers`: those of all archives, merged |
| Files beside `index.json` | no |
| Directory layout, and the bytes of whole files | no |

### Parts

A large face may be split in the 12-file form. The catalog is the authority, and no tile may be lost without an error.
A writer must stop with an error when:

- a listed part is missing, or is not named `face{f}-{P}-{ix}-{iy}.pmtiles` after its entry;
- a part holds a tile of an order below `minOrder`, or a tile outside its tile (`ix`, `iy` of order `P`);
- the face archive of a face that has parts holds a tile of order `minOrder` or higher;
- a tile address appears twice;
- the number of tiles differs from `tiles` of a part, or from `tiles` at the top of the catalog.

ET SPEC does not say clearly what a face without parts may hold in a bundle that has `parts` (section 6 moves only
large faces; section 7 reads every order from `minOrder` up in parts). A writer keeps those tiles and warns.

`unpack` writes one archive per face, without `parts`.

## 9. Reading a tile

ET SPEC says that a reader starts from `index.json`. The metadata takes its place:

1. Read the first 16,384 bytes; parse the header; decompress the root directory; read the metadata.
   Check `kind`, `lat` and `ellipsoid` (section 5). Skip the bundle if `lat` is not `"authalic"`, or if one of the others is unknown.
2. If bit `face` of the face mask is 0, or the Norder is outside MinOrder..MaxOrder, the tile does not exist.
3. Compute the TileID, search the root directory (binary search with run lengths), follow leaf pointers.
4. Read `length` bytes at `tile data offset + offset`; remove the tile compression if needed.

Notes for readers (not required):

- Tiles are stored in TileID order when `clustered` is set, so the coarse Norders come first in the tile data.
  Reading the first part of the file ahead can save requests on a first view.
- Elevation tiles of `format: "hpxd"` (HPXD.md of ET SPEC) store heights relative to a coarser tile, `orderStep` orders up. To decode one,
  a reader needs its ancestors up to `rootOrder`; they can be requested in parallel. A missing tile at a held order means that the
  ancestor is good enough. The tiles are raw DEFLATE data inside, so the tile compression in the header is `none`: the decoder inflates them.
- Some browsers queue concurrent Range requests to one URL behind their HTTP cache. In Chromium,
  `fetch` with `cache: "no-store"` avoids this.

## 10. Acknowledgments and licenses

The file structure of equat is based on PMTiles v3 (Protomaps, CC0). Tile coordinates follow the EqualTiles
specification (Kenji Yoshida, CC BY 4.0), which this text refers to but does not copy.
HEALPix: Górski et al. 2005, ApJ 622, 759.

This document is CC0-1.0.
