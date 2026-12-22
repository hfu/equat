import fs from "node:fs/promises";
import path from "node:path";
import { Compression, TileType } from "pmtiles";
import { HEADER_LENGTH, ROOT_AREA, faceIxIyToTileId, tileIdToFaceIxIy, writeHeader, MAX_ORDER } from "@equat/core";
import { PmtilesFile } from "./pmtilesFace.js";
import { ExternalSorter, BufWriter, getU64 } from "./extsort.js";
import { TILE_REC, assemble, packTiles, tileRecord } from "./tilepack.js";
import { compressSync, decompressSync } from "./util.js";

export interface PackOptions {
  /** directory with index.json and face{f}.pmtiles */
  inputDir: string;
  output: string;
  /** compression of directories and metadata inside the .equat file. Default gzip. */
  internalCompression?: number;
  /** [minLon, minLat, maxLon, maxLat]. Default: `bounds` of index.json, else the union of the face headers, else the whole world. */
  bbox?: [number, number, number, number];
  /** Where temp files go. Default: next to the output. */
  tmpDir?: string;
  /** Memory for sorting, in bytes (split between the sorts). Default 64 MiB */
  memory?: number;
  /** false: store every tile even if the same bytes are stored already */
  dedupe?: boolean;
  /** Max bytes of the compressed root directory. Default 16240 (16384 - 144). Lower it only to test leaf directories. */
  maxRootBytes?: number;
  /** entries per leaf directory in streaming mode (test hook) */
  leafSize?: number;
  /** entries kept in memory before leaf directories are streamed (test hook) */
  inMemoryEntries?: number;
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

type Bbox = [number, number, number, number];
/** A bounds value that can be trusted: four numbers, in range, min below max (antimeridian boxes are not). */
function validBbox(b: unknown): Bbox | undefined {
  if (!Array.isArray(b) || b.length !== 4 || !b.every((v) => Number.isFinite(v))) return undefined;
  const [w, s, e, n] = b as Bbox;
  return w >= -180 && e <= 180 && s >= -90 && n <= 90 && w < e && s < n ? [w, s, e, n] : undefined;
}

/**
 * Memory use is bounded (about `memory` bytes plus small buffers) however many tiles there are:
 * tiles go through an external sort, and duplicates are found by sorting hashes on disk.
 */
export async function pack(opts: PackOptions): Promise<PackResult> {
  const log = opts.log ?? (() => {});
  const ic = opts.internalCompression ?? Compression.Gzip;
  const memory = Math.max(1 << 20, Math.floor((opts.memory ?? 64 << 20) / 2));
  const index = JSON.parse(await fs.readFile(path.join(opts.inputDir, "index.json"), "utf8"));
  const listed: number[] = (index.faces ?? []).map((f: any) => f.face);
  const files = new Map<number, PmtilesFile>();
  const tmp = await fs.mkdtemp(path.join(opts.tmpDir ?? path.dirname(path.resolve(opts.output)), ".equat-tmp-"));
  try {
    for (let f = 0; f < 12; f++) {
      const p = path.join(opts.inputDir, `face${f}.pmtiles`);
      const present = await fs.stat(p).then(() => true, () => false);
      if (present) files.set(f, await PmtilesFile.open(p));
      else if (listed.includes(f)) throw new Error(`index.json lists face ${f} but ${p} does not exist`);
    }
    if (!files.size) throw new Error(`no face{f}.pmtiles in ${opts.inputDir}`);

    const faceBounds: (Bbox | undefined)[] = [];

    // 1. send every tile of every face into an external sort by TileID
    const sorter = new ExternalSorter({ dir: tmp, recSize: TILE_REC, keySize: 8, memory });
    let tileType = -1, tileCompression = -1;
    let vectorLayers: Map<string, any> | undefined;
    const baseMeta: Record<string, any> = {};
    for (const [face, file] of files) {
      const h = file.header;
      if (tileType >= 0 && (tileType !== h.tileType || tileCompression !== h.tileCompression)) {
        throw new Error(`face ${face}: tile type/compression differs from the other faces`);
      }
      tileType = h.tileType;
      tileCompression = h.tileCompression;
      faceBounds.push(validBbox([h.minLon, h.minLat, h.maxLon, h.maxLat]));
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
      let n = 0;
      for await (const t of file.tiles()) {
        if (t.z > MAX_ORDER) throw new Error(`face ${face}: Norder ${t.z} is beyond ${MAX_ORDER}`);
        await sorter.add(tileRecord(faceIxIyToTileId(face, t.z, t.x, t.y), face, t.offset, t.length));
        n++;
      }
      log(`face ${face}: ${n} tiles`);
    }
    const fmt = String(index.format ?? "").toLowerCase();
    if (fmt && FORMAT_TYPE[fmt] !== undefined && FORMAT_TYPE[fmt] !== tileType) {
      log(`warning: index.json says format "${fmt}" but the faces have tile type ${tileType}`);
    }

    // 2. write the sorted list to a file; learn the face mask and the order range
    const orderFile = path.join(tmp, "order.bin");
    const ow = new BufWriter(await fs.open(orderFile, "w"));
    let count = 0, firstId = -1, lastId = -1, faceMask = 0;
    for await (const r of sorter.finish()) {
      const id = getU64(r, 0);
      if (id === lastId) throw new Error(`duplicate tile ${id}`);
      if (count === 0) firstId = id;
      lastId = id;
      faceMask |= 1 << r.readUInt32BE(8);
      await ow.write(r);
      count++;
    }
    await ow.flush();
    await ow.fh.close();
    if (!count) throw new Error("no tiles");
    const minOrder = tileIdToFaceIxIy(firstId).order, maxOrder = tileIdToFaceIxIy(lastId).order;

    let bbox = opts.bbox ?? validBbox(index.bounds);
    if (!bbox && faceBounds.every((b) => b)) {
      const all = faceBounds as Bbox[];
      bbox = [Math.min(...all.map((b) => b[0])), Math.min(...all.map((b) => b[1])), Math.max(...all.map((b) => b[2])), Math.max(...all.map((b) => b[3]))];
    }
    if (!bbox) log("warning: no usable bounds in index.json or the face headers; writing the whole world (use --bbox)");

    const res = await writeEquat({
      orderFile, count, dir: tmp, memory, faceMask, tileType, tileCompression, minOrder, maxOrder,
      read: (src, off, len) => files.get(src)!.read(files.get(src)!.header.tileDataOffset + off, len),
      meta: { ...baseMeta, ...index, ...(vectorLayers ? { vector_layers: [...vectorLayers.values()] } : {}) },
      output: opts.output, internalCompression: ic, bbox, dedupe: opts.dedupe,
      maxRootBytes: opts.maxRootBytes, leafSize: opts.leafSize, inMemoryEntries: opts.inMemoryEntries, log
    });
    return res;
  } finally {
    for (const f of files.values()) await f.close();
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

export interface WriteEquatParams {
  /** sorted tile records (see tilepack.ts), `count` of them */
  orderFile: string;
  count: number;
  /** work directory for temp files (must exist) */
  dir: string;
  memory: number;
  faceMask: number;
  tileType: number;
  tileCompression: number;
  minOrder: number;
  maxOrder: number;
  read: (src: number, offset: number, length: number) => Promise<Uint8Array>;
  /** becomes the metadata JSON; `equaltiles` is added, `healpix` removed */
  meta: Record<string, any>;
  output: string;
  internalCompression?: number;
  bbox?: [number, number, number, number];
  dedupe?: boolean;
  maxRootBytes?: number;
  leafSize?: number;
  inMemoryEntries?: number;
  log?: (s: string) => void;
}

/** Steps 3 and 4 of pack: store the tiles once each, build the directories, write the .equat file. */
export async function writeEquat(o: WriteEquatParams): Promise<PackResult> {
  const log = o.log ?? (() => {});
  const ic = o.internalCompression ?? Compression.Gzip;
  const { orderFile, count, memory, faceMask, tileType, tileCompression, minOrder, maxOrder } = o;
  const tmp = o.dir;
  const index = o.meta;
  const opts = { output: o.output, bbox: o.bbox, dedupe: o.dedupe, maxRootBytes: o.maxRootBytes, leafSize: o.leafSize, inMemoryEntries: o.inMemoryEntries };
    // 3. store the tiles once each, build the directories
    const packed = await packTiles({
      orderFile, count, dir: tmp, memory,
      dedupe: opts.dedupe === false ? "none" : "content",
      compress: (b) => compressSync(b, ic), decompress: (b) => decompressSync(b, ic),
      read: o.read,
      maxRootBytes: opts.maxRootBytes ?? ROOT_AREA - HEADER_LENGTH,
      leafSize: opts.leafSize, inMemoryEntries: opts.inMemoryEntries
    });

    // 4. metadata, header, output
    const meta: Record<string, any> = { ...index, equaltiles: { spec: "0.1", extent: index.extent ?? 4096, tileY: "up" } };
    delete meta.healpix;
    meta.minOrder ??= minOrder;
    meta.maxOrder ??= maxOrder;
    const metaBytes = compressSync(new TextEncoder().encode(JSON.stringify(meta)), ic);
    const rootOffset = HEADER_LENGTH;
    const metadataOffset = rootOffset + packed.root.length;
    const leafOffset = metadataOffset + metaBytes.length;
    const dataOffset = leafOffset + packed.leavesLength;
    const [minLon, minLat, maxLon, maxLat] = opts.bbox ?? [-180, -90, 180, 90];
    const header = writeHeader({
      rootOffset, rootLength: packed.root.length,
      metadataOffset, metadataLength: metaBytes.length,
      leafOffset, leafLength: packed.leavesLength,
      dataOffset, dataLength: packed.dataLength,
      numAddressedTiles: packed.numTiles, numTileEntries: packed.numEntries, numTileContents: packed.numContents,
      clustered: true, internalCompression: ic, tileCompression, tileType,
      minOrder, maxOrder, minLon, minLat, maxLon, maxLat,
      centerOrder: minOrder, centerLon: (minLon + maxLon) / 2, centerLat: (minLat + maxLat) / 2,
      faceMask
    });
    await assemble(opts.output, [
      header, packed.root, metaBytes,
      ...(packed.leavesFile ? [{ file: packed.leavesFile, length: packed.leavesLength }] : []),
      { file: packed.dataFile, length: packed.dataLength }
    ]);
    const bytes = dataOffset + packed.dataLength;
    log(`wrote ${opts.output}: ${packed.numTiles} tiles, ${packed.numEntries} entries, ${packed.numContents} contents, ${packed.numLeaves} leaves, ${bytes} bytes`);
    return { tiles: packed.numTiles, entries: packed.numEntries, contents: packed.numContents, leaves: packed.numLeaves, bytes };
}
