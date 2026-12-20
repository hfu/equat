// Stage 4 measurement: the directories of a 12-file EqualTiles bundle, rebuilt as one .equat directory
// with two TileID layouts, and the requests a first view needs. Only directories are read, never tile data.
//
//   node scripts/measure-layouts.mjs --local <bundle-dir>            (face{f}.pmtiles on disk)
//   node scripts/measure-layouts.mjs --hf <dataset-url> --cache <dir>  (Range requests; leaf directories only)
//
// Layouts:  Z = TileID is UNIQ - 4 (Z-order inside a face)      H = same face/order blocks, Hilbert inside a face (as PMTiles).
// A tile's content is identified by (face, source offset): the source files are deduplicated already, so this
// finds every repeat inside one face. Repeats across faces cannot be seen without tile data.
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { gunzipSync, gzipSync } from "node:zlib";
import { bytesToHeader, tileIdToZxy, zxyToTileId } from "pmtiles";
import { deserializeDirectory, interleave, orderBase } from "@equat/core";
import { DirBuilder } from "@equat/writer";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, v) => (x.startsWith("--") ? [...a, [x.slice(2), v[i + 1]]] : a), []));
const UA = { "User-Agent": "equat-measure (experimental)" };
const gz = (b) => new Uint8Array(gzipSync(b, { level: 9 }));
const gunz = (b) => new Uint8Array(gunzipSync(b));
const dec = (b, c) => (c === 2 ? gunz(b) : b);

async function range(url, from, len) {
  const r = await fetch(url, { headers: { ...UA, Range: `bytes=${from}-${from + len - 1}` } });
  if (r.status !== 206 && r.status !== 200) throw new Error(`${url} ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

/** header, root and leaf bytes of face f */
async function faceDirs(f) {
  if (args.local) {
    const fh = await fs.open(path.join(args.local, `face${f}.pmtiles`), "r").catch(() => null);
    if (!fh) return null;
    const head = Buffer.alloc(16384);
    await fh.read(head, 0, 16384, 0);
    const h = bytesToHeader(head.buffer.slice(head.byteOffset, head.byteOffset + 16384));
    const root = new Uint8Array(h.rootDirectoryLength); await fh.read(root, 0, root.length, h.rootDirectoryOffset);
    const leaves = new Uint8Array(h.leafDirectoryLength); if (leaves.length) await fh.read(leaves, 0, leaves.length, h.leafDirectoryOffset);
    await fh.close();
    return { h, root, leaves };
  }
  const base = `${args.hf.replace(/\/$/, "")}/face${f}.pmtiles`;
  const cache = path.join(args.cache, `face${f}`);
  await fs.mkdir(args.cache, { recursive: true });
  let h, root, leaves;
  try {
    const hb = await fs.readFile(`${cache}.head`);
    h = bytesToHeader(hb.buffer.slice(hb.byteOffset, hb.byteOffset + 16384));
    root = new Uint8Array(await fs.readFile(`${cache}.root`)); leaves = new Uint8Array(await fs.readFile(`${cache}.leaves`));
  } catch {
    const hb = await range(base, 0, 16384);
    h = bytesToHeader(hb.buffer.slice(0, 16384));
    root = await range(base, h.rootDirectoryOffset, h.rootDirectoryLength);
    leaves = h.leafDirectoryLength ? await range(base, h.leafDirectoryOffset, h.leafDirectoryLength) : new Uint8Array();
    await fs.writeFile(`${cache}.head`, hb); await fs.writeFile(`${cache}.root`, root); await fs.writeFile(`${cache}.leaves`, leaves);
  }
  return { h, root, leaves };
}

// ---- read every face ----
const faces = [];
for (let f = 0; f < 12; f++) {
  const d = await faceDirs(f);
  if (!d) continue;
  const { h } = d;
  const rootEntries = deserializeDirectory(dec(d.root, h.internalCompression));
  const ents = [];
  for (const e of rootEntries) {
    if (e.runLength > 0) ents.push(e);
    else ents.push(...deserializeDirectory(dec(d.leaves.subarray(e.offset, e.offset + e.length), h.internalCompression)));
  }
  // per tile (in source order): z, x, y, uid of its content
  const n = h.numAddressedTiles;
  const z = new Uint8Array(n), x = new Uint32Array(n), y = new Uint32Array(n), uidOf = new Uint32Array(n);
  const uidMap = new Map(); const uidLen = [];
  let i = 0;
  for (const e of ents) {
    let u = uidMap.get(e.offset);
    if (u === undefined) { u = uidLen.length; uidMap.set(e.offset, u); uidLen.push(e.length); }
    for (let k = 0; k < e.runLength; k++, i++) { const [zz, xx, yy] = tileIdToZxy(e.tileId + k); z[i] = zz; x[i] = xx; y[i] = yy; uidOf[i] = u; }
  }
  if (i !== n) throw new Error(`face ${f}: ${i} tiles, header says ${n}`);
  faces.push({ f, h, rootLen: d.root.length, leavesLen: d.leaves.length, rootBytes: d.root, n, z, x, y, uid: uidOf, uidLen: Uint32Array.from(uidLen), srcEntries: ents.length });
  console.error(`face ${f}: ${n} tiles, ${ents.length} entries, ${uidLen.length} contents`);
}
const minZ = Math.min(...faces.map((F) => F.h.minZoom)), maxZ = Math.max(...faces.map((F) => F.h.maxZoom));

// ---- rebuild with a layout ----
async function build(layout) {
  const dir = await fs.mkdtemp(path.join(args.tmp ?? os.tmpdir(), "equat-measure-"));
  const total = faces.reduce((a, F) => a + F.n, 0);
  const db = new DirBuilder({ dir, compress: gz, decompress: gunz, maxRootBytes: 16384 - 144, estEntries: total });
  const newOff = new Map(faces.map((F) => [F.f, new Float64Array(F.uidLen.length).fill(-1)]));
  let cursor = 0, entries = 0, runs = 0, longest = 0, tiles = 0;
  let pend = null;
  const flush = async () => { if (pend) { await db.add(pend); entries++; if (pend.runLength > 1) runs++; longest = Math.max(longest, pend.runLength); pend = null; } };
  for (let zz = minZ; zz <= maxZ; zz++) {
    for (const F of faces) {
      // tiles of this order in source order (sorted by Hilbert id); find the block
      let lo = F.zLo?.[zz]; 
      if (!F.zLo) {
        F.zLo = new Array(maxZ + 2).fill(F.n); F.zHi = new Array(maxZ + 2).fill(F.n);
        for (let i = F.n - 1; i >= 0; i--) F.zLo[F.z[i]] = i;
        for (let i = 0; i < F.n; i++) F.zHi[F.z[i]] = i + 1;
        lo = F.zLo[zz];
      }
      const hi = F.zHi[zz] ?? lo;
      if (lo === undefined || lo >= hi) continue;
      const m = hi - lo;
      let idx;
      if (layout === "Z") {
        const keys = new Float64Array(m);
        for (let k = 0; k < m; k++) keys[k] = interleave(F.x[lo + k], F.y[lo + k]) * 16777216 + k;
        keys.sort();
        idx = (k) => lo + (keys[k] % 16777216);
      } else idx = (k) => lo + k;
      const base = layout === "Z" ? orderBase(zz) + F.f * 4 ** zz : orderBase(zz) + F.f * 4 ** zz;
      const hb = layout === "H" ? (4 ** zz - 1) / 3 : 0;
      for (let k = 0; k < m; k++) {
        const t = idx(k);
        const id = layout === "Z" ? base + interleave(F.x[t], F.y[t]) : base + (zxyToTileId(zz, F.x[t], F.y[t]) - hb);
        const u = F.uid[t], no = newOff.get(F.f);
        if (no[u] < 0) { no[u] = cursor; cursor += F.uidLen[u]; }
        tiles++;
        if (pend && pend.tileId + pend.runLength === id && pend.offset === no[u]) pend.runLength++;
        else { await flush(); pend = { tileId: id, offset: no[u], length: F.uidLen[u], runLength: 1 }; }
      }
    }
  }
  await flush();
  const r = await db.finish();
  // look up directories later: keep root and leaves
  const leaves = r.leavesFile ? new Uint8Array(await fs.readFile(r.leavesFile)) : new Uint8Array();
  await fs.rm(dir, { recursive: true, force: true });
  return { layout, tiles, entries, runs, longest, dataBytes: cursor, root: r.root, leaves, numLeaves: r.numLeaves };
}

const results = {};
for (const layout of ["H", "Z"]) {
  const b = await build(layout);
  results[layout] = b;
  if (args.save) { await fs.mkdir(args.save, { recursive: true }); await fs.writeFile(path.join(args.save, `${layout}.root`), b.root); await fs.writeFile(path.join(args.save, `${layout}.leaves`), b.leaves); }
  console.error(`${layout}: ${b.entries} entries (${b.runs} runs, longest ${b.longest}), root ${b.root.length} B, leaves ${b.leaves.length} B in ${b.numLeaves}, directories ${b.root.length + b.leaves.length} B`);
}

console.log(JSON.stringify(Object.fromEntries(Object.entries(results).map(([k, v]) => [k, { tiles: v.tiles, entries: v.entries, runs: v.runs, longest: v.longest, dataBytes: v.dataBytes, rootBytes: v.root.length, leafBytes: v.leaves.length, leaves: v.numLeaves, directoryBytes: v.root.length + v.leaves.length }])), null, 1));
console.log(JSON.stringify({ twelveFiles: { rootBytes: faces.reduce((a, F) => a + F.rootLen, 0), leafBytes: faces.reduce((a, F) => a + F.leavesLen, 0), entries: faces.reduce((a, F) => a + F.srcEntries, 0), contents: faces.reduce((a, F) => a + F.uidLen.length, 0), dataBytes: faces.reduce((a, F) => a + F.h.tileDataLength, 0) } }, null, 1));
