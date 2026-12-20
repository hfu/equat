import fs from "node:fs/promises";
import { Compression } from "pmtiles";
import { assemble, packTiles } from "./tilepack.js";
import type { PackTilesParams } from "./tilepack.js";
import { compressSync, decompressSync } from "./util.js";

export interface FaceFileParams {
  output: string;
  /** tiles ordered by PMTiles tile id (records as in tilepack.ts, id = PMTiles tile id) */
  orderFile: string;
  count: number;
  read: PackTilesParams["read"];
  dedupe: PackTilesParams["dedupe"];
  dir: string;
  memory: number;
  metadata: Record<string, unknown>;
  tileType: number;
  tileCompression: number;
  minZoom: number;
  maxZoom: number;
  /** degrees */
  bounds: [number, number, number, number];
  center: [number, number, number];
  internalCompression?: number;
  maxRootBytes?: number;
  leafSize?: number;
  inMemoryEntries?: number;
}

/** Streams a PMTiles v3 file (clustered, tiles deduplicated). */
export async function writePmtilesFile(p: FaceFileParams): Promise<{ tiles: number; entries: number; contents: number; bytes: number }> {
  const ic = p.internalCompression ?? Compression.Gzip;
  const codec = { compress: (b: Uint8Array) => compressSync(b, ic), decompress: (b: Uint8Array) => decompressSync(b, ic) };
  const packed = await packTiles({ ...p, ...codec, maxRootBytes: p.maxRootBytes ?? 16384 - 127 });
  const metaBytes = compressSync(new TextEncoder().encode(JSON.stringify(p.metadata)), ic);
  const rootOffset = 127, metaOffset = 16384;
  if (packed.root.length > metaOffset - rootOffset) throw new Error("root directory too large");
  const leafOffset = metaOffset + metaBytes.length;
  const dataOffset = leafOffset + packed.leavesLength;

  const hdr = new Uint8Array(127);
  const dv = new DataView(hdr.buffer);
  hdr.set(new TextEncoder().encode("PMTiles"), 0);
  dv.setUint8(7, 3);
  const u64 = (o: number, v: number) => { dv.setUint32(o, v % 4294967296, true); dv.setUint32(o + 4, Math.floor(v / 4294967296), true); };
  [rootOffset, packed.root.length, metaOffset, metaBytes.length, leafOffset, packed.leavesLength, dataOffset, packed.dataLength,
    packed.numTiles, packed.numEntries, packed.numContents].forEach((v, i) => u64(8 + 8 * i, v));
  dv.setUint8(96, 1); dv.setUint8(97, ic); dv.setUint8(98, p.tileCompression); dv.setUint8(99, p.tileType);
  dv.setUint8(100, p.minZoom); dv.setUint8(101, p.maxZoom);
  p.bounds.forEach((v, i) => dv.setInt32(102 + 4 * i, Math.round(v * 1e7), true));
  dv.setUint8(118, p.center[0]);
  dv.setInt32(119, Math.round(p.center[1] * 1e7), true);
  dv.setInt32(123, Math.round(p.center[2] * 1e7), true);

  await assemble(p.output, [
    hdr, packed.root, new Uint8Array(metaOffset - rootOffset - packed.root.length), metaBytes,
    ...(packed.leavesFile ? [{ file: packed.leavesFile, length: packed.leavesLength }] : []),
    { file: packed.dataFile, length: packed.dataLength }
  ]);
  const bytes = (await fs.stat(p.output)).size;
  return { tiles: packed.numTiles, entries: packed.numEntries, contents: packed.numContents, bytes };
}
