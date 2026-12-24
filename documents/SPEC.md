# equat: EqualTiles Package, version 0.1 (draft)

This text is released under CC0-1.0.

> **Status.** This is an experiment made to give input to the EqualTiles specification, which belongs to
> Kenji Yoshida. It is not a separate standard. Names, numbers and rules here may change or be dropped.

equat packs the tiles of one EqualTiles bundle into **one file** (extension `.equat`).
The file layout follows PMTiles v3 (Protomaps). Tile coordinates and tile contents follow the
EqualTiles specification (called "ET SPEC" below; section numbers refer to its 0.1 draft, as of commit `e20f792`, 2026-12-20).
This document does not change what is inside a tile.

Words "must", "should" and "may" have their usual meaning.

## 1. Overview

A file has five parts, in this order, as in PMTiles v3 section 2:

1. header (144 bytes)
2. root directory (compressed)
3. JSON metadata (compressed)
4. leaf directories (optional, each compressed)
5. tile data

The header and the root directory must fit in the first 16,384 bytes. So the compressed root directory
is at most 16,240 bytes. A reader can open a file with one range request for the first 16,384 bytes.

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
| 0x63 | 1 | tile type | PMTiles v3 values: 0 unknown, 1 MVT, 2 PNG, 3 JPEG, 4 WebP, 5 AVIF, 6 MLT |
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

The metadata is a UTF-8 JSON object, compressed with the internal compression. Unknown keys must be ignored.

Required:

- `equaltiles`: `{ "spec": "0.1", "extent": 4096, "tileY": "up" }`. This is the `healpix` section
  of ET SPEC section 6 without `face` (the face comes from the TileID).
- The keys of ET SPEC section 7 (`index.json`): `made`, `source`, `attribution`, `layers`, `format`,
  `minOrder`, `maxOrder`. `layers` is for vector bundles only: raster and elevation bundles have no layers and omit it.
  Raster and elevation bundles also have `kind`, `encoding`, `width`.
- `vector_layers` when the tile type is MVT or MLT (as in PMTiles v3 section 5).

Recommended:

- `replaces`, `covers`, `zUnit` with the meaning they have in ET SPEC.
- `faces`, `tiles`, `bytes` of `index.json`. These are reference values; the header is the truth.
  A file made from a bundle with `parts` has no `faces`: in such a catalog they count the face archives only.

- `coverage`: `{ "bboxes": [[w, s, e, n], ...], "emptyCellsWritten": false }`. Written by `bake`: the boxes (degrees) that were baked. Cells
  inside them that have no tile are empty, not missing, unless the producer says otherwise.

Optional:

- The covered area as an IVOA MOC string (key to be decided; not specified in 0.1).

`parts` of `index.json` (ET SPEC section 7) must not be in the metadata: it describes how a bundle is cut into files,
and one `.equat` file is one archive. A reader must not report a `parts` key that it finds.

### Latitude type

ET SPEC section 2 and 7 say which latitude the tiles use. equat copies the key names of the ET SPEC catalog:

- `lat`: `"authalic"` or `"geodetic"`. If the key is missing, the file is read as **geodetic**.
- `ellipsoid`: `"WGS84"` or `"GRS80"`. If missing, WGS84.

A reader that meets another value must warn and must not draw the tiles silently. The difference between
the two latitudes is up to about 0.128 degrees (about 14 km). One map must not mix files of different latitude
types. These keys are not in the header.

## 6. Compression and tile type

- Internal compression applies to directories and metadata. Tile compression applies to every tile.
- Values are those of PMTiles v3 section 3 (see the header table). A reader may support only some of them
  and must report an unsupported one.
- All tiles in one file have the same tile type and the same tile compression.
- The bytes inside a tile follow ET SPEC section 5 unchanged. equat adds no coordinate rule.

## 7. Extending the format

- Compatibility is managed by the version byte. A reader must not open a version it does not know.
- New sections may be added in a later version by putting their offset and length into the reserved bytes.
  Version 1 defines none.

## 8. Conversion from and to the 12-file form

- **pack**: `index.json`, `face{f}.pmtiles` and, when the catalog has `parts` (ET SPEC sections 6 and 7), every archive
  in `parts.files` become one `.equat` file. Tile bytes are copied as stored and are never recompressed. Identical
  tiles are stored once.
- **unpack**: the reverse. Tile bytes are identical after a round trip. Directory layout and the bytes of
  the whole files may differ.

In the 12-file form, a tile is `z = Norder, x = ix, y = iy` (ET SPEC section 6).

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

1. Read the first 16,384 bytes; parse the header; decompress the root directory.
2. If bit `face` of the face mask is 0, or the Norder is outside MinOrder..MaxOrder, the tile does not exist.
3. Compute the TileID, search the root directory (binary search with run lengths), follow leaf pointers.
4. Read `length` bytes at `tile data offset + offset`; remove the tile compression if needed.

Notes for readers (not required):

- Tiles are stored in TileID order when `clustered` is set, so the coarse Norders come first in the tile data.
  Reading the first part of the file ahead can save requests on a first view.
- Some elevation encodings (for example hpxd) store a tile relative to its parent. To decode one, a reader
  needs its ancestors; they can be requested in parallel.
- Some browsers queue concurrent Range requests to one URL behind their HTTP cache. In Chromium,
  `fetch` with `cache: "no-store"` avoids this.

## 10. Acknowledgments and licenses

The file structure of equat is based on PMTiles v3 (Protomaps, CC0). Tile coordinates follow the EqualTiles
specification (Kenji Yoshida, CC BY 4.0), which this text refers to but does not copy.
HEALPix: Górski et al. 2005, ApJ 622, 759.

This document is CC0-1.0.
