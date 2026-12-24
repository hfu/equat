# equat and the EqualTiles specification

This page compares equat with the [EqualTiles specification](https://github.com/kenjiyoshidahome2026-bit/equaltiles/blob/main/SPEC.md)
("ET SPEC"), section by section, as of its commit `5a8ebc6` (2026-12-24). It says what works, what does not work yet,
and how each point was checked. ET SPEC belongs to Kenji Yoshida; the rules are only named here, not copied.

Checked on 2026-12-25 with equat `5e23c9f`. Numbers such as **I1** point to the plan in
[notes/interop-plan-2026-12-25.md](notes/interop-plan-2026-12-25.md) (Japanese).

- **yes**: done, with a check
- **partly**: works for some bundles, or not checked fully
- **no**: not done

## In short

- **Tiles are safe.** `pack` and `unpack` never change a tile. The numbering agrees with healpy.
- **Vector bundles of the Earth** (the OpenStreetMap ones) keep their whole catalog in a round trip.
- **Elevation and image bundles** can be packed and read, but `unpack` adds a wrong `extent` and loses part of the
  `healpix` section (I4, I5).
- **Moon and planet bundles** can be packed, but the reader warns about an ellipsoid that ET SPEC allows (I6).
- **`bake`** does not meet two geometry rules everywhere. Long edges over latitude 41.94 degrees north or south, and long
  edges in low orders, are not bent finely enough (I1). A feature over a face edge loses a part (I3).

## Sections 1 to 4: faces, angles, coordinates, numbers

| Rule | State | Check, or what is missing |
|---|---|---|
| 12 faces, NESTED numbers, `ix` in the even bits | yes | 314 points at Norder 0, 1, 3, 10, 18 and 24 give the same 1,884 numbers as healpy 1.20; 198 cell centres agree within 1e-13 degrees |
| Key across orders | yes | TileID = UNIQ − 4; the same 1,884 tiles, both ways |
| Norder up to 24 | yes | Same limit |
| Authalic latitude, WGS84 and GRS80 | yes | `bake` computes it; Tahiti and Sapporo are drawn in the right place |
| Missing `lat` means geodetic | yes | Reader and `bake-verify` |
| Ellipsoids `MOON`, `MERCURY`, `VENUS`, `MARS` | no | The reader warns "unknown ellipsoid". Published Moon bundles write `Moon`, not `MOON` (I6) |
| Bodies and latitude types are not mixed | no | The reader gives the values, but there is no check when two files are put on one map (I7) |

## Section 5: inside a tile

equat copies tiles, so a packed bundle is as good as its source. The rows below are about tiles that `bake` makes.

| Rule | State | Check, or what is missing |
|---|---|---|
| y up, outer rings counter-clockwise | yes | 454,682 polygons of Sapporo, orders 11-14: none the wrong way round |
| Cut at the tile edge, no buffer | yes | Same file: no vertex outside 0..extent, buildings aside |
| Both neighbours end at the same point | partly | Polygons: 10,024 of 10,036 cut points agree. Lines: 83,056 of 83,410. Some of the others only touch the edge; not all are explained (I2) |
| Points added where an edge bends | partly | Edges are split at a fixed length, a quarter of a tile. HEALPix has a fold at latitude ±41.94 degrees: edges over it were up to 31 units off (of 4096) in GSI data of southern Hokkaido, at orders 5 to 13 (about 5 m at order 13). Away from the fold, long edges are within 0.7 units from order 7 up, but 11 units off at order 3 and more below (I1) |
| Features that reach another face | no | Only the part on the face of the first vertex is written. A test box over longitude 90 loses half. Japan is inside face 1 and is not affected (I3) |
| A point is in one tile | yes | By its face coordinates |
| A building is whole, in the tile of its centroid | partly | Yes for one footprint. A building of several separate footprints is split, each to its own tile (I11) |
| Buildings carry `ground`; layers `buildings`, `buildings3d` | no | `bake` keeps the layers and properties of its source and does not read an elevation bundle (I11) |
| Raster, elevation, 3D meshes | copied | `bake` does not make them |

## Section 6: archives

| Rule | State | Check, or what is missing |
|---|---|---|
| Read `face{f}.pmtiles`, z = Norder, x = ix, y = iy | yes | Tahiti: 8,991 tiles, the same bytes as pmtiles.js reads |
| Read parts | yes | 18 tests; Tahiti cut into 100 parts. No bundle with parts is published yet |
| Refuse archives that are not on this grid | no | `pack` checks `healpix.face` only. An archive without a `healpix` section, or with another `scheme`, is taken without a word (I10) |
| Write a correct `healpix` section | partly | Yes for vector tiles. For raster and elevation tiles `unpack` writes the vector form: `width`, `col`, `row`, `kind`, `encoding`, `rootOrder`, `tol` are lost, and a wrong `extent` is added (I5) |
| Not read as Web Mercator | yes | Another magic number: PMTiles readers stop with an error |

## Section 7: catalog

Checked with the 12 catalogs on Hugging Face that could be read on 2026-12-25 (elevation, colour, OpenStreetMap; the Earth, the Moon, Mars,
Mercury, Venus), each with the archive metadata of its face 0 and one dummy tile.

| Rule | State | Check, or what is missing |
|---|---|---|
| `getIndex()` gives the catalog | partly | The same for all 12. A catalog that has `name`, `type`, `description` or `version` would lose them (I8) |
| `unpack` gives the catalog | partly | The same for the 3 vector catalogs. For the other 9, `extent: 4096` is added (I4) |
| `extent` for vector tiles only | no | Same point (I4) |
| Unknown `kind` is skipped | no | The reader and the MapLibre bridge do not look at `kind` (I7) |
| `faces` entries have `face` and `file` | partly | Not in files made by `bake`: they have no `file` (I9) |
| `minOrder`, `maxOrder` are right | partly | `pack` copies them without a check against the tiles; the header is right (I10) |
| Files beside `index.json` | no | `attributionFile` of `equaltiles-dem` is not packed, and `pack` does not say so (I10) |
| `replaces`, `covers`, `zUnit` | copied | A viewer has to act on them |
| `parts` | yes | Read by `pack`, never written to a `.equat` file |

## What a program needs to read both forms

| | 12-file form | `.equat` |
|---|---|---|
| Start | `index.json` | first 16,384 bytes, then `getIndex()` |
| Which faces | `faces` | `faces`, or the face mask of the header |
| One tile | archive of the face (or part), z/x/y = Norder/ix/iy | TileID of (face, Norder, ix, iy) |
| Tile bytes | the same | the same |
| `kind`, `lat`, `ellipsoid`, `replaces`, `covers`, ... | the same keys | the same keys |

After the tile is read, nothing depends on the form. The MapLibre bridge (`@equat/maplibre`) uses this: it gives the
plugin `getIndex()` and a function that reads a tile.

## Open questions about ET SPEC

These were met while comparing. They are notes, not requests, and nothing here has been sent.

1. **Moon.** Section 2 says `"MOON"`; the published catalogs say `"Moon"`.
2. **`healpix` section of raster archives.** Section 6 shows the vector form only. Published archives have `width`, `col`, `row`,
   `kind`, `encoding` and more, and no `extent` or `tileY`.
3. **Bent edges.** Section 5 says that points are added, but not how close the result must be. equat plans for half a unit.
4. **Parts.** What may a face without parts hold from `minOrder` up? Do `faces[].tiles` and `bytes` count parts? (See issue 19 of this repository.)
5. **Files beside the catalog.** `attributionFile` is used but not described.
6. **Building of several footprints.** Is it one building with one representative point, or several?
