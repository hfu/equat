import fs from "node:fs/promises";
import path from "node:path";
import { Compression, TileType } from "pmtiles";
import { HEADER_LENGTH, ROOT_AREA, buildDirectories, faceIxIyToTileId, tileIdToFaceIxIy, writeHeader, MAX_ORDER } from "@equat/core";
import type { Entry } from "@equat/core";
import { PmtilesFile } from "./pmtilesFace.js";
import { compressSync, sha256 } from "./util.js";

export interface PackOptions {
  /** directory with index.json and face{f}.pmtiles */
  inputDir: string;
  output: string;
  /** compression of directories and metadata inside the .equat file. Default gzip. */
  internalCompression?: number;
  /** [minLon, minLat, maxLon, maxLat]. Default: the whole world. */
  bbox?: [number, number, number, number];
  /** Max bytes of the compressed root directory. Default 16240 (16384 - 144). Lower it only to test leaf directories. */
  maxRootBytes?: number;
  log?: (s: string) => void;
}

export interface PackResult {
  tiles: number;
  entries: number;
  contents: number;
  leaves: number;
  bytes: number;
}

const FORMAT_TYPE: Record<string, number> = { mvt: TileType.Mvt, mlt: TileType.Mlt, png: TileType.Png, jpeg: TileType.Jpeg, jpg: TileType.Jpeg, webp: TileType.Webp, avif: TileType.Avif };
/** Keys of a face archive's metadata that carry over into the .equat metadata (the rest is face specific). */
const FACE_META_KEEP = ["name", "type", "description", "attribution", "version"];

interface Row {
  id: number;
  face: number;
  offset: number;
  length: number;
}

export async function pack(opts: PackOptions): Promise<PackResult> {
  const log = opts.log ?? (() => {});
  const ic = opts.internalCompression ?? Compression.Gzip;
  const index = JSON.parse(await fs.readFile(path.join(opts.inputDir, "index.json"), "utf8"));
  const listed: number[] = (index.faces ?? []).map((f: any) => f.face);
  const files = new Map<number, PmtilesFile>();
  for (let f = 0; f < 12; f++) {
    const p = path.join(opts.inputDir, `face${f}.pmtiles`);
    const present = await fs.stat(p).then(() => true, () => false);
    if (present) files.set(f, await PmtilesFile.open(p));
    else if (listed.includes(f)) throw new Error(`index.json lists face ${f} but ${p} does not exist`);
  }
  if (!files.size) throw new Error(`no face{f}.pmtiles in ${opts.inputDir}`);

  // 1. gather rows and check that the faces agree
  const rows: Row[] = [];
  let tileType = -1, tileCompression = -1;
  let vectorLayers: Map<string, any> | undefined;
  let baseMeta: Record<string, any> = {};
  for (const [face, file] of files) {
    const h = file.header;
    if (tileType >= 0 && (tileType !== h.tileType || tileCompression !== h.tileCompression)) {
      throw new Error(`face ${face}: tile type/compression differs from the other faces`);
    }
    tileType = h.tileType;
    tileCompression = h.tileCompression;
    const meta = await file.metadata();
    if (meta.healpix?.face !== undefined && meta.healpix.face !== face) throw new Error(`face${face}.pmtiles says it is face ${meta.healpix.face}`);
    if (!Object.keys(baseMeta).length) for (const k of FACE_META_KEEP) if (meta[k] !== undefined) baseMeta[k] = meta[k];
    for (const vl of meta.vector_layers ?? []) {
      vectorLayers ??= new Map();
      const cur = vectorLayers.get(vl.id);
      if (!cur) vectorLayers.set(vl.id, { ...vl, fields: { ...(vl.fields ?? {}) } });
      else {
        Object.assign(cur.fields, vl.fields ?? {});
        if (vl.minzoom !== undefined) cur.minzoom = Math.min(cur.minzoom ?? vl.minzoom, vl.minzoom);
        if (vl.maxzoom !== undefined) cur.maxzoom = Math.max(cur.maxzoom ?? vl.maxzoom, vl.maxzoom);
      }
    }
    const faceTiles = await file.tiles();
    for (const t of faceTiles) {
      if (t.z > MAX_ORDER) throw new Error(`face ${face}: Norder ${t.z} is beyond ${MAX_ORDER}`);
      rows.push({ id: faceIxIyToTileId(face, t.z, t.x, t.y), face, offset: t.offset, length: t.length });
    }
    log(`face ${face}: ${faceTiles.length} tiles`);
  }
  rows.sort((a, b) => a.id - b.id);
  for (let i = 1; i < rows.length; i++) if (rows[i]!.id === rows[i - 1]!.id) throw new Error(`duplicate tile ${rows[i]!.id}`);
  const fmt = String(index.format ?? "").toLowerCase();
  if (fmt && FORMAT_TYPE[fmt] !== undefined && FORMAT_TYPE[fmt] !== tileType) {
    log(`warning: index.json says format "${fmt}" but the faces have tile type ${tileType}`);
  }

  // 2. write the tile data (in TileID order, identical contents stored once) to a temp file
  const tmp = `${opts.output}.data.tmp`;
  const dataFh = await fs.open(tmp, "w");
  const seen = new Map<string, { offset: number; length: number }>();
  const entries: Entry[] = [];
  let dataLen = 0, contents = 0;
  for (const r of rows) {
    const bytes = await files.get(r.face)!.tileBytes(r);
    if (bytes.length !== r.length) throw new Error(`short read in face ${r.face}`);
    const h = sha256(bytes);
    let loc = seen.get(h);
    if (!loc) {
      loc = { offset: dataLen, length: bytes.length };
      await dataFh.write(bytes, 0, bytes.length, dataLen);
      dataLen += bytes.length;
      contents++;
      seen.set(h, loc);
    }
    const prev = entries[entries.length - 1];
    if (prev && prev.offset === loc.offset && prev.length === loc.length && prev.tileId + prev.runLength === r.id) prev.runLength++;
    else entries.push({ tileId: r.id, offset: loc.offset, length: loc.length, runLength: 1 });
  }
  await dataFh.close();

  // 3. metadata
  const first = rows[0]!, last = rows[rows.length - 1]!;
  let faceMask = 0;
  for (const r of rows) faceMask |= 1 << r.face;
  const minOrder = tileIdToFaceIxIy(first.id).order;
  const maxOrder = tileIdToFaceIxIy(last.id).order;
  const meta: Record<string, any> = {
    ...baseMeta,
    ...index,
    equaltiles: { spec: "0.1", extent: index.extent ?? 4096, tileY: "up" }
  };
  delete meta.healpix;
  if (vectorLayers) meta.vector_layers = [...vectorLayers.values()];
  meta.minOrder ??= minOrder;
  meta.maxOrder ??= maxOrder;
  const metaBytes = compressSync(new TextEncoder().encode(JSON.stringify(meta)), ic);

  // 4. directories and assembly
  const dirs = buildDirectories(entries, (b) => compressSync(b, ic), opts.maxRootBytes ?? ROOT_AREA - HEADER_LENGTH);
  const rootOffset = HEADER_LENGTH;
  const metadataOffset = rootOffset + dirs.root.length;
  const leafOffset = metadataOffset + metaBytes.length;
  const dataOffset = leafOffset + dirs.leaves.length;
  const [minLon, minLat, maxLon, maxLat] = opts.bbox ?? [-180, -90, 180, 90];
  const header = writeHeader({
    rootOffset, rootLength: dirs.root.length,
    metadataOffset, metadataLength: metaBytes.length,
    leafOffset, leafLength: dirs.leaves.length,
    dataOffset, dataLength: dataLen,
    numAddressedTiles: rows.length, numTileEntries: entries.length, numTileContents: contents,
    clustered: true, internalCompression: ic, tileCompression, tileType,
    minOrder, maxOrder, minLon, minLat, maxLon, maxLat,
    centerOrder: minOrder, centerLon: (minLon + maxLon) / 2, centerLat: (minLat + maxLat) / 2,
    faceMask
  });
  const out = await fs.open(opts.output, "w");
  await out.write(header);
  await out.write(dirs.root);
  await out.write(metaBytes);
  await out.write(dirs.leaves);
  const src = await fs.open(tmp, "r");
  const buf = new Uint8Array(4 << 20);
  for (let pos = 0; pos < dataLen; ) {
    const { bytesRead } = await src.read(buf, 0, Math.min(buf.length, dataLen - pos), pos);
    if (!bytesRead) throw new Error("temp file ended early");
    await out.write(buf, 0, bytesRead);
    pos += bytesRead;
  }
  await src.close();
  await out.close();
  await fs.rm(tmp);
  for (const f of files.values()) await f.close();
  const bytes = dataOffset + dataLen;
  log(`wrote ${opts.output}: ${rows.length} tiles, ${entries.length} entries, ${contents} contents, ${dirs.numLeaves} leaves, ${bytes} bytes`);
  return { tiles: rows.length, entries: entries.length, contents, leaves: dirs.numLeaves, bytes };
}
