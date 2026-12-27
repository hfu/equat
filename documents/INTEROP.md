# equat and the EqualTiles specification

This page compares equat with the [EqualTiles specification](https://github.com/kenjiyoshidahome2026-bit/equaltiles/blob/main/SPEC.md)
("ET SPEC"), section by section, as of its commit `0d4c923` (2026-12-25). It says what works, what does not work yet,
and how each point was checked. ET SPEC belongs to Kenji Yoshida; the rules are only named here, not copied.

Checked on 2026-12-25 with equat `5e23c9f` against ET SPEC `5a8ebc6`, updated with each fix since, and with the changes of ET SPEC up to `0d4c923` (D32, D34). Numbers such as **I1** point to the plan in
[notes/interop-plan-2026-12-25.md](notes/interop-plan-2026-12-25.md) (Japanese).

- **yes**: done, with a check
- **partly**: works for some bundles, or not checked fully
- **no**: not done

To check a bundle, in either form: `equat check <bundle-dir|file.equat|url>`. It looks at the catalog, the `healpix` sections and
the geometry of vector tiles. `node scripts/check-healpy.mjs` compares the numbers with healpy.

## In short

- **Tiles are safe.** `pack` and `unpack` never change a tile. The numbering agrees with healpy.
- **The catalog is safe.** It comes back unchanged for vector, elevation and image bundles, also those of the Moon and the planets.
- **Bundles that must not be drawn** are told by the reader (`usable`) and refused by the MapLibre bridge.
- **`bake`** follows the geometry rules of section 5, except for buildings of several footprints and building layers (I11).

## Sections 1 to 4: faces, angles, coordinates, numbers

| Rule | State | Check, or what is missing |
|---|---|---|
| 12 faces, NESTED numbers, `ix` in the even bits | yes | 314 points at Norder 0, 1, 3, 10, 18 and 24 give the same 1,884 numbers as healpy 1.20; 198 cell centres agree within 1e-13 degrees |
| Key across orders | yes | TileID = UNIQ − 4; the same 1,884 tiles, both ways |
| Norder up to 24 | yes | Same limit |
| Authalic latitude, WGS84 and GRS80 | yes | `bake` computes it; Tahiti and Sapporo are drawn in the right place |
| `lat` is always `authalic`; other bundles are not EqualTiles | yes | `pack` and `bake` refuse another or a missing `lat`; the reader warns and `usable` is false; `addEquatBundle` throws; `check` and `bake-verify` fail. Older files can still be read and unpacked, with a warning. All 12 catalogs on Hugging Face say `authalic` (D32) |
| Ellipsoids `MOON`, `MERCURY`, `VENUS`, `MARS` | yes | The reader knows the six names, without case (published Moon bundles write `Moon`), and gives the `body`. `bake` makes Earth bundles only |
| Bodies are not mixed | yes | `addEquatBundle` refuses a body other than the Earth. A program that uses the reader alone checks `usable` and `body` itself |

## Section 5: inside a tile

equat copies tiles, so a packed bundle is as good as its source. The rows below are about tiles that `bake` makes.

| Rule | State | Check, or what is missing |
|---|---|---|
| y up, outer rings counter-clockwise | yes | 454,682 polygons of Sapporo, orders 11-14: none the wrong way round |
| Cut at the tile edge, no buffer | yes | Same file: no vertex outside 0..extent, buildings aside |
| Both neighbours end at the same point | yes | Tests with random shapes. Sapporo, orders 11-14: 10,630 of 10,636 cut ends of polygons agree; at the other 6 the neighbour has only a sliver without area. Lines: 83,475 of 83,576; in the random test every true cut agrees, so the others are taken to be ends and pieces shorter than a unit (not looked at one by one) (D25) |
| Points added where an edge bends | yes | Points are added until an edge is within half a unit (of 4096) of its true curve, also at the fold of HEALPix at latitude ±41.94 degrees. Tests at orders 0 to 14; GSI data over the fold in southern Hokkaido is within 0.4 units, up to 31 before (D23) |
| Features that reach another face | yes | Cut once for each face. On the ellipsoid, the area of test boxes over the corners and edges of the faces, the antimeridian and the poles is kept within 0.1% at orders 2 and 4. Cut points on the two sides of a face edge are rounded on their own and may be a unit apart (D27) |
| A point is in one tile | yes | By its face coordinates |
| A building is whole, in the tile of its centroid | partly | Yes for one footprint. A building of several separate footprints is split, each to its own tile (I11) |
| Buildings carry `ground`; layers `buildings`, `buildings3d` | no | On purpose for now: `bake` keeps the layers and properties of its source, so its output is a map, not a buildings bundle in the sense of ET SPEC (I11) |
| Trees: a layer `trees` in a buildings bundle | copied | `bake` does not make it. `check` looks that the features are points and that `ground` has one value per point; no published bundle has trees yet, so this is tested with made-up tiles only |
| Raster, elevation, 3D meshes | copied | `bake` does not make them |
| Elevation as `hpxd` (HPXD.md) | copied | `check` compares the held orders, the header of each tile (version, width, gap) and its ancestor with the catalog. It does not decode heights. 17 tiles of the 5 published elevation bundles, one per held order, fit these rules, ancestors not looked at |

## Section 6: archives

| Rule | State | Check, or what is missing |
|---|---|---|
| Read `face{f}.pmtiles`, z = Norder, x = ix, y = iy | yes | Tahiti: 8,991 tiles, the same bytes as pmtiles.js reads |
| Read parts | yes | 18 tests; Tahiti cut into 100 parts. No bundle with parts is published yet |
| Refuse archives that are not on this grid | yes | `pack` stops when the `healpix` section is missing or has another `scheme`, `z`, `x` or `y` |
| Write a correct `healpix` section | yes | `pack` keeps the section and `unpack` writes it back. From a file made before 2026-12-25, raster tiles get only `kind`, `encoding` and `width` |
| Not read as Web Mercator | yes | Another magic number: PMTiles readers stop with an error |

## Section 7: catalog

Checked with the 12 catalogs on Hugging Face that could be read on 2026-12-25 (elevation, colour, OpenStreetMap; the Earth, the Moon, Mars,
Mercury, Venus), each with the archive metadata of its face 0 and one dummy tile at its first and last order.

| Rule | State | Check, or what is missing |
|---|---|---|
| `getIndex()` gives the catalog | yes | The same for all 12, also with a `name` or `version` of its own |
| `unpack` gives the catalog | yes | The same for all 12 |
| `extent` for vector tiles only | yes | Tests with elevation, image and surfel catalogs |
| Unknown `kind` is skipped | yes | The reader warns and `usable` is false; `addEquatBundle` throws |
| `faces` entries have `face` and `file` | yes | `bake` writes both; the reader adds `file` for older files |
| `minOrder`, `maxOrder` are right | yes | `pack` writes the orders of the tiles, and warns |
| `overview`: coarse orders made later, land and water only | copied | `check` looks that these orders have tiles, are coarser than `from`, and hold only polygons (of `overview.layers`, when given). Face 10 of the published OpenStreetMap bundle passes |
| `levels.step`: only every N-th order is held | copied | Not in ET SPEC; the published OpenStreetMap catalogs use it. `check` compares it with the orders of the tiles: face 10 of the base map (step 2), face 6 of the places (step 4) and Tahiti pass. Without `step`, an order without tiles is a note. `bake` makes every order. Viewers have to act on it; maplibre-gl-equaltiles does since commit `e950501` |
| Files beside `index.json` | partly | Not packed. `pack` warns about `attributionFile`, and stops if there is no `attribution` |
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

These were met while comparing. They are notes, not requests. They were sent on 2026-12-25 as
[issue 10 of EqualTiles](https://github.com/kenjiyoshidahome2026-bit/equaltiles/issues/10).

1. **Moon.** Section 2 says `"MOON"`; the published catalogs say `"Moon"`.
2. **`healpix` section of raster archives.** Section 6 shows the vector form only. Published archives have `width`, `col`, `row`,
   `kind`, `encoding` and more, and no `extent` or `tileY`.
3. **Bent edges.** Section 5 says that points are added, but not how close the result must be. `bake` stays within half a unit.
4. **Parts.** What may a face without parts hold from `minOrder` up? Do `faces[].tiles` and `bytes` count parts? (See issue 19 of this repository.)
5. **Files beside the catalog.** `attributionFile` is used but not described.
6. **Building of several footprints.** Is it one building with one representative point, or several?

Met later, and not sent:

7. **`levels.step`.** The published vector catalogs use it, and the reference reader reads it, but section 7 does not describe it.
8. **`faces[].tiles`.** In the published OpenStreetMap catalog the numbers of the faces do not count the tiles of the later overview
   orders (8 to 17 tiles a face); `tiles` at the top does.
