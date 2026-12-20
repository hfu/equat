// Stage 4 measurement: do the most repeated tiles of different faces have the same bytes?
// For each face, the 3 contents with most tiles are fetched (only if under 64 KiB) and hashed.
//   node scripts/measure-shared.mjs --hf <dataset-url> --cache <dir used by measure-layouts.mjs>
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { bytesToHeader } from "pmtiles";
import { deserializeDirectory } from "@equat/core";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, v) => (x.startsWith("--") ? [...a, [x.slice(2), v[i + 1]]] : a), []));
const gunz = (b) => new Uint8Array(gunzipSync(b));
const rows = [];
for (let f = 0; f < 12; f++) {
  const base = path.join(args.cache, `face${f}`);
  const hb = await fs.readFile(`${base}.head`);
  const h = bytesToHeader(hb.buffer.slice(hb.byteOffset, hb.byteOffset + 16384));
  const rootEntries = deserializeDirectory(gunz(await fs.readFile(`${base}.root`)));
  const leaves = await fs.readFile(`${base}.leaves`);
  const ents = [];
  for (const e of rootEntries) ents.push(...(e.runLength > 0 ? [e] : deserializeDirectory(gunz(leaves.subarray(e.offset, e.offset + e.length)))));
  const count = new Map(), len = new Map();
  for (const e of ents) { count.set(e.offset, (count.get(e.offset) ?? 0) + e.runLength); len.set(e.offset, e.length); }
  const top = [...count].sort((a, b) => b[1] - a[1]).slice(0, 3);
  for (const [off, n] of top) {
    const length = len.get(off);
    let hash = null;
    if (length < 65536) {
      const r = await fetch(`${args.hf}/face${f}.pmtiles`, { headers: { "User-Agent": "equat-measure (experimental)", Range: `bytes=${h.tileDataOffset + off}-${h.tileDataOffset + off + length - 1}` } });
      hash = createHash("sha256").update(new Uint8Array(await r.arrayBuffer())).digest("hex").slice(0, 12);
    }
    rows.push({ face: f, tiles: n, bytes: length, hash });
  }
}
console.log(JSON.stringify(rows));
const byHash = new Map();
for (const r of rows) if (r.hash) { const a = byHash.get(r.hash) ?? { faces: new Set(), bytes: r.bytes, tiles: 0 }; a.faces.add(r.face); a.tiles += r.tiles; byHash.set(r.hash, a); }
for (const [hash, a] of byHash) console.log(hash, "bytes", a.bytes, "in faces", [...a.faces].join(","), "tiles", a.tiles);
