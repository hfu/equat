// Stage 4 measurement: how many requests a first view needs, for the 12-file form and for one .equat file.
// Reads the directories saved by measure-layouts.mjs (--cache for the 12 files, --save for the rebuilt .equat) and
// walks them the way a PMTiles reader does: header + root (one request of 16 KiB), one request per leaf, one per tile.
//   12 files: index.json (1) + per touched face (header+root) + leaves + tiles
//   .equat:   header+root+metadata (1: the reader keeps the first 16 KiB, and the metadata is inside it when the root is small) + leaves + tiles
import fs from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { bytesToHeader, findTile, zxyToTileId } from "pmtiles";
import { deserializeDirectory, faceIxIyToTileId, orderBase } from "@equat/core";
import { Healpix, cellsInBbox } from "../packages/bake/dist/healpix.js";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, v) => (x.startsWith("--") ? [...a, [x.slice(2), v[i + 1]]] : a), []));
const gunz = (b) => new Uint8Array(gunzipSync(b));
const dec = (b, c) => (c === 2 ? gunz(b) : b);
const hp = new Healpix(args.lat ?? "authalic");

const src = {};
for (let f = 0; f < 12; f++) {
  const hb = await fs.readFile(path.join(args.cache, `face${f}.head`));
  const h = bytesToHeader(hb.buffer.slice(hb.byteOffset, hb.byteOffset + 16384));
  const root = deserializeDirectory(dec(new Uint8Array(await fs.readFile(path.join(args.cache, `face${f}.root`))), h.internalCompression));
  src[f] = { h, root, leaves: new Uint8Array(await fs.readFile(path.join(args.cache, `face${f}.leaves`))), memo: new Map() };
}
const eq = { root: deserializeDirectory(gunz(await fs.readFile(path.join(args.save, "Z.root")))), leaves: new Uint8Array(await fs.readFile(path.join(args.save, "Z.leaves"))), memo: new Map() };
const eqComp = 2;
const META_GUESS = 4096; // index.json of the bundle is 1.3 KB; vector_layers add some
if (144 + eq.root.length /* compressed */ > 0 && 144 + (await fs.stat(path.join(args.save, 'Z.root'))).size + META_GUESS > 16384) console.error('warning: metadata may not fit in the first 16 KiB');

/** finds the entry; returns { leaf: key|null, found } */
function walk(d, comp, id) {
  const e = findTile(d.root, id);
  if (!e) return { leaf: null, found: false };
  if (e.runLength > 0) return { leaf: null, found: true };
  const key = e.offset;
  let leaf = d.memo.get(key);
  if (!leaf) { leaf = deserializeDirectory(dec(d.leaves.subarray(e.offset, e.offset + e.length), comp)); d.memo.set(key, leaf); }
  const t = findTile(leaf, id);
  return { leaf: key, found: !!t && t.runLength > 0 };
}

const views = [
  ["Tahiti (inside the fixture area), 0.1 deg, order 10", [-149.3, -17.8, -149.2, -17.7], 10],
  ["Sapporo, 0.3 deg, order 10", [141.2, 43.0, 141.5, 43.2], 10],
  ["Paris, 1 deg, order 8", [1.9, 48.4, 2.9, 49.4], 8],
  ["Face corner (lon 0, lat 41.8), 2 deg, order 8", [-1, 40.8, 1, 42.8], 8],
  ["Europe, 40 x 25 deg, order 6", [-10, 35, 30, 60], 6],
  ["World, order 4", [-180, -85, 179.99, 85], 4]
];
const out = [];
for (const [name, bbox, order] of views) {
  const cells = cellsInBbox(hp, bbox, order);
  const faces = new Set(), leavesTwelve = new Set(), leavesOne = new Set();
  let tilesTwelve = 0, tilesOne = 0;
  for (const c of cells) {
    const { face, ix, iy } = hp.cellOf(order, c);
    const a = walk(src[face], src[face].h.internalCompression, zxyToTileId(order, ix, iy));
    faces.add(face);
    if (a.leaf !== null) leavesTwelve.add(`${face}:${a.leaf}`);
    if (a.found) tilesTwelve++;
    const b = walk(eq, eqComp, faceIxIyToTileId(face, order, ix, iy));
    if (b.leaf !== null) leavesOne.add(b.leaf);
    if (b.found) tilesOne++;
  }
  const twelve = 1 + faces.size + leavesTwelve.size + tilesTwelve;
  const one = 1 + leavesOne.size + tilesOne;
  out.push({ view: name, cells: cells.length, faces: faces.size, tiles: tilesOne, tilesTwelveFiles: tilesTwelve, leaves12: leavesTwelve.size, leavesOne: leavesOne.size, requests12: twelve, requestsOne: one, beforeFirstTile12: 1 + faces.size + leavesTwelve.size, beforeFirstTileOne: 1 + leavesOne.size });
}
console.log(JSON.stringify(out, null, 1));
