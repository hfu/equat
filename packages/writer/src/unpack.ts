import fs from "node:fs/promises";
import path from "node:path";
import { Compression, zxyToTileId } from "pmtiles";
import { buildDirectories } from "@equat/core";
import type { Entry } from "@equat/core";
import { open } from "@equat/reader";
import { compressSync, sha256 } from "./util.js";

export interface UnpackOptions {
  input: string;
  outputDir: string;
  log?: (s: string) => void;
}

const NOT_INDEX = new Set(["equaltiles", "vector_layers", "name", "type", "description", "version", "faces", "tiles", "bytes", "minzoom", "maxzoom", "compression"]);

function pmtilesHeader(h: Record<string, number>): Uint8Array {
  const out = new Uint8Array(127);
  const dv = new DataView(out.buffer);
  out.set(new TextEncoder().encode("PMTiles"), 0);
  dv.setUint8(7, 3);
  const u64 = (o: number, v: number) => { dv.setUint32(o, v % 4294967296, true); dv.setUint32(o + 4, Math.floor(v / 4294967296), true); };
  [h.rootOffset, h.rootLength, h.metaOffset, h.metaLength, h.leafOffset, h.leafLength, h.dataOffset, h.dataLength, h.addressed, h.entries, h.contents]
    .forEach((v, i) => u64(8 + 8 * i, v!));
  dv.setUint8(96, 1); dv.setUint8(97, h.internalCompression!); dv.setUint8(98, h.tileCompression!); dv.setUint8(99, h.tileType!);
  dv.setUint8(100, h.minZoom!); dv.setUint8(101, h.maxZoom!);
  dv.setInt32(102, h.minLon!, true); dv.setInt32(106, h.minLat!, true); dv.setInt32(110, h.maxLon!, true); dv.setInt32(114, h.maxLat!, true);
  dv.setUint8(118, h.centerZoom!); dv.setInt32(119, h.centerLon!, true); dv.setInt32(123, h.centerLat!, true);
  return out;
}

/** .equat -> index.json + face{f}.pmtiles. Tile bytes are copied as stored (never recompressed). */
export async function unpack(opts: UnpackOptions): Promise<{ faces: number[]; tiles: number }> {
  const log = opts.log ?? (() => {});
  const ar = await open(opts.input);
  const h = ar.header;
  const meta = ar.getMetadata();
  const ic = Compression.Gzip;
  const eq = meta.equaltiles ?? { extent: 4096 };
  await fs.mkdir(opts.outputDir, { recursive: true });

  const byFace = new Map<number, { id: number; eq: number; z: number; x: number; y: number }[]>();
  let total = 0;
  for await (const t of ar.tiles()) {
    if (!byFace.has(t.face)) byFace.set(t.face, []);
    byFace.get(t.face)!.push({ id: zxyToTileId(t.order, t.ix, t.iy), eq: t.tileId, z: t.order, x: t.ix, y: t.iy });
    total++;
  }
  const facesOut: { face: number; file: string; tiles: number; bytes: number }[] = [];
  for (const face of [...byFace.keys()].sort((a, b) => a - b)) {
    const tiles = byFace.get(face)!.sort((a, b) => a.id - b.id);
    const file = `face${face}.pmtiles`;
    const seen = new Map<string, { offset: number; length: number }>();
    const chunks: Uint8Array[] = [];
    const entries: Entry[] = [];
    let dataLen = 0, contents = 0;
    for (const t of tiles) {
      const bytes = (await ar.getTileById(t.eq)) as Uint8Array;
      const key = sha256(bytes);
      let loc = seen.get(key);
      if (!loc) { loc = { offset: dataLen, length: bytes.length }; chunks.push(bytes); dataLen += bytes.length; contents++; seen.set(key, loc); }
      const prev = entries[entries.length - 1];
      if (prev && prev.offset === loc.offset && prev.length === loc.length && prev.tileId + prev.runLength === t.id) prev.runLength++;
      else entries.push({ tileId: t.id, offset: loc.offset, length: loc.length, runLength: 1 });
    }
    const zs = tiles.map((t) => t.z);
    const minZoom = Math.min(...zs), maxZoom = Math.max(...zs);
    const fm: Record<string, any> = {};
    for (const k of ["name", "type", "description", "attribution", "version"]) if (meta[k] !== undefined) fm[k] = meta[k];
    if (meta.format !== undefined) fm.format = meta.format;
    fm.minzoom = minZoom; fm.maxzoom = maxZoom;
    if (meta.vector_layers) fm.vector_layers = meta.vector_layers;
    fm.healpix = { scheme: "healpix-face", face, z: "Norder", x: "ix", y: "iy", extent: eq.extent ?? 4096, tileY: eq.tileY ?? "up" };
    fm.compression = h.tileCompression === Compression.Gzip ? "gzip" : h.tileCompression === Compression.None ? "none" : String(h.tileCompression);
    const metaBytes = compressSync(new TextEncoder().encode(JSON.stringify(fm)), ic);
    const dirs = buildDirectories(entries, (b) => compressSync(b, ic), 16384 - 127);
    const rootOffset = 127, metaOffset = 16384;
    const leafOffset = metaOffset + metaBytes.length;
    const dataOffset = leafOffset + dirs.leaves.length;
    const hdr = pmtilesHeader({
      rootOffset, rootLength: dirs.root.length, metaOffset, metaLength: metaBytes.length,
      leafOffset, leafLength: dirs.leaves.length, dataOffset, dataLength: dataLen,
      addressed: tiles.length, entries: entries.length, contents,
      internalCompression: ic, tileCompression: h.tileCompression, tileType: h.tileType,
      minZoom, maxZoom,
      minLon: Math.round(h.minLon * 1e7), minLat: Math.round(h.minLat * 1e7), maxLon: Math.round(h.maxLon * 1e7), maxLat: Math.round(h.maxLat * 1e7),
      centerZoom: minZoom, centerLon: Math.round(h.centerLon * 1e7), centerLat: Math.round(h.centerLat * 1e7)
    });
    const pad = new Uint8Array(metaOffset - rootOffset - dirs.root.length);
    if (pad.length < 0) throw new Error("root directory too large");
    const parts = [hdr, dirs.root, pad, metaBytes, dirs.leaves, ...chunks];
    await fs.writeFile(path.join(opts.outputDir, file), Buffer.concat(parts));
    facesOut.push({ face, file, tiles: tiles.length, bytes: dataOffset + dataLen });
    log(`wrote ${file}: ${tiles.length} tiles`);
  }
  const index: Record<string, any> = {};
  for (const [k, v] of Object.entries(meta)) if (!NOT_INDEX.has(k)) index[k] = v;
  index.extent ??= eq.extent;
  index.faces = facesOut;
  index.tiles = facesOut.reduce((a, f) => a + f.tiles, 0);
  index.bytes = facesOut.reduce((a, f) => a + f.bytes, 0);
  await fs.writeFile(path.join(opts.outputDir, "index.json"), JSON.stringify(index, null, 2) + "\n");
  await ar.close();
  return { faces: facesOut.map((f) => f.face), tiles: total };
}
