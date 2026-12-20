# Draft: a note to Kenji Yoshida (for hfu to review and send)

Status: **draft. Not sent.** hfu decides if, where and when. Suggested place: a GitHub issue or discussion on the EqualTiles
repository, or an email. Edit freely; the facts below come from `documents/notes/stage4-measurements.md`.

---

**Subject: An experiment: EqualTiles in one file (`.equat`)**

Dear Kenji,

Thank you for EqualTiles. I like that one HEALPix cell is one tile, and that the cost of a map follows area, not latitude.

I tried a small experiment and would like to share it, in case it is useful to you. It is not a proposal for a new
standard. Please use any part of it, or none.

**What I tried.** A bundle today is `index.json` plus up to 12 PMTiles files. I packed the same bundle into one file that keeps
the PMTiles v3 structure (header, root directory, metadata, leaf directories, tile data). Differences:

- the magic is `equat`, the header has a 16-bit face mask, and `index.json` goes into the metadata;
- the TileID is your UNIQ minus 4, so one directory covers all faces and orders.

The repository has a draft spec, a writer (`pack`, `unpack`, `verify`), a reader, a MapLibre bridge that uses
maplibre-gl-equaltiles, and a `bake` command. The unpacked tiles of a packed file have the same hashes as the originals.
A demo shows the 12-file form and the `.equat` form side by side with the same pixels: https://github.com/hfu/equat

**What I measured** on `equaltiles-osm-mlt` (31.1 million tiles; I read the directories only, not the tiles):

- Directories: 52.76 MB in 12 files, 51.51 MB in one file. This is about 0.26% of the tile data (20.0 GB). So the size is not the reason to
  choose one form.
- A first view needs fewer requests when it touches several faces: for example 82 against 79 for a 2-degree view at a
  face corner, and 1,504 against 1,482 for the whole world at order 4. For one face the difference is 0 or 1.
  The number of round trips in series is the same. I did not measure time.
- Z-order TileIDs (UNIQ − 4) against Hilbert inside a face: the directories are 0.6% larger with Z-order, and runs are shorter. In this
  bundle almost every tile is different, so runs matter little either way.
- Some of the most repeated tiles (tiny sea tiles of 74 to 142 bytes) are the same in several faces. Sharing them across faces would save only a few hundred bytes.

So I think the main gain is simple handling: one file to copy, one URL to give, one header to read, and no `index.json` mismatch.
It is not a gain in size or speed. If that is not worth a second form, I understand.

**Things I am not sure about**, where your view would help:

1. Should the face mask and the metadata keys (`lat`, `ellipsoid`, `coverage`) stay as I wrote them, or follow your next SPEC?
2. Is UNIQ − 4 a good TileID for you, or do you prefer a face-local Hilbert order, as in PMTiles?
3. For sparse bakes, I record the baked boxes in the metadata and do not write empty tiles. Is that compatible with how you think about `covers`?

I have not changed anything in your repositories, and nothing here asks for work from you.
Thank you for your time. If you would like me to change anything, or to stop, please tell me.

Best regards,
hfu

---

Notes for hfu (not part of the message):

- Check the numbers once more before sending; they are from 2026-12-20.
- The repository is public on GitHub. The demo goes live when GitHub Pages builds `docs/` from `main`.
- If you prefer, send it as a short issue in the EqualTiles repository, with the first two paragraphs and the list of questions.
