/**
 * Streaming core shared by pack and unpack: from a TileID-ordered list of tiles (a file of 24-byte
 * records) it stores each distinct tile once in a temp file and builds the directories.
 * Memory use does not grow with the number of tiles.
 *
 * Record layout (big endian): id u64 | src u32 | length u32 | offset u64. `src` and `offset` say where to read the bytes.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { buildDirectories, deserializeDirectory, serializeDirectory } from "@equat/core";
import type { Entry } from "@equat/core";
import { BufWriter, ExternalSorter, getU64, putU64, readRecords } from "./extsort.js";

export const TILE_REC = 24;

export function tileRecord(id: number, src: number, offset: number, length: number): Buffer {
  const b = Buffer.alloc(TILE_REC);
  putU64(b, 0, id);
  b.writeUInt32BE(src, 8);
  b.writeUInt32BE(length, 12);
  putU64(b, 16, offset);
  return b;
}

export interface Codec {
  compress(b: Uint8Array): Uint8Array;
  decompress(b: Uint8Array): Uint8Array;
}

export interface DirResult {
  root: Uint8Array;
  leavesFile?: string;
  leavesLength: number;
  numLeaves: number;
  numEntries: number;
}

export interface DirOptions extends Codec {
  dir: string;
  maxRootBytes: number;
  /** entries per leaf directory in streaming mode. Default: enough that the root stays small. */
  leafSize?: number;
  /** up to this many entries are kept in memory and the old exact method is used. Default 32768 */
  inMemoryEntries?: number;
  /** upper bound of the number of entries (to choose the leaf size) */
  estEntries: number;
}

/** Collects entries in order and makes the root directory and the leaf directories (in a temp file). */
export class DirBuilder {
  private buffered: Entry[] = [];
  private streaming = false;
  private leafSize = 0;
  private chunk: Entry[] = [];
  private rootEntries: Entry[] = [];
  private leaves?: BufWriter;
  private leavesPath?: string;
  private numEntries = 0;
  private generation = 0;

  constructor(private o: DirOptions) {}

  async add(e: Entry): Promise<void> {
    this.numEntries++;
    if (!this.streaming) {
      this.buffered.push(e);
      if (this.buffered.length > (this.o.inMemoryEntries ?? 32768)) await this.startStreaming();
      return;
    }
    this.chunk.push(e);
    if (this.chunk.length >= this.leafSize) await this.flushChunk();
  }

  private async openLeaves(): Promise<void> {
    this.leavesPath = path.join(this.o.dir, `leaves${this.generation++}.bin`);
    this.leaves = new BufWriter(await fs.open(this.leavesPath, "w+"));
  }

  private async startStreaming(): Promise<void> {
    this.streaming = true;
    this.leafSize = this.o.leafSize ?? Math.max(4096, Math.ceil(this.o.estEntries / 1000));
    await this.openLeaves();
    const pending = this.buffered;
    this.buffered = [];
    for (const e of pending) {
      this.chunk.push(e);
      if (this.chunk.length >= this.leafSize) await this.flushChunk();
    }
  }

  private async flushChunk(): Promise<void> {
    if (!this.chunk.length) return;
    const c = this.o.compress(serializeDirectory(this.chunk));
    this.rootEntries.push({ tileId: this.chunk[0]!.tileId, offset: this.leaves!.pos, length: c.length, runLength: 0 });
    await this.leaves!.write(c);
    this.chunk = [];
  }

  async finish(): Promise<DirResult> {
    if (!this.streaming) {
      const d = buildDirectories(this.buffered, this.o.compress, this.o.maxRootBytes);
      let leavesFile: string | undefined;
      if (d.leaves.length) {
        await this.openLeaves();
        await this.leaves!.write(d.leaves);
        await this.leaves!.flush();
        leavesFile = this.leavesPath;
        await this.leaves!.fh.close();
      }
      return { root: d.root, leavesFile, leavesLength: d.leaves.length, numLeaves: d.numLeaves, numEntries: this.numEntries };
    }
    await this.flushChunk();
    await this.leaves!.flush();
    let root = this.o.compress(serializeDirectory(this.rootEntries));
    while (root.length > this.o.maxRootBytes && this.rootEntries.length > 1) {
      await this.mergeLeaves();
      root = this.o.compress(serializeDirectory(this.rootEntries));
    }
    await this.leaves!.flush();
    await this.leaves!.fh.close();
    return { root, leavesFile: this.leavesPath, leavesLength: this.leaves!.pos, numLeaves: this.rootEntries.length, numEntries: this.numEntries };
  }

  /** The root is too big: join pairs of leaves into one, reading the old leaves back from the temp file. */
  private async mergeLeaves(): Promise<void> {
    const old = this.leaves!, oldPath = this.leavesPath!, oldRoot = this.rootEntries;
    await old.flush();
    this.rootEntries = [];
    await this.openLeaves();
    for (let i = 0; i < oldRoot.length; i += 2) {
      const entries: Entry[] = [];
      for (const r of oldRoot.slice(i, i + 2)) {
        entries.push(...deserializeDirectory(this.o.decompress(await old.read(r.offset, r.length))));
      }
      const c = this.o.compress(serializeDirectory(entries));
      this.rootEntries.push({ tileId: entries[0]!.tileId, offset: this.leaves!.pos, length: c.length, runLength: 0 });
      await this.leaves!.write(c);
    }
    await old.fh.close();
    await fs.rm(oldPath);
  }
}

/** Positions (in the ordered list) of tiles whose key equals an earlier tile's: yields [pos, firstPos] in pos order. */
async function* findDuplicates(dir: string, memory: number, count: number, keys: AsyncIterable<Uint8Array>): AsyncGenerator<[number, number]> {
  const s1 = new ExternalSorter({ dir, recSize: 24, keySize: 24, memory });
  const rec = Buffer.alloc(24);
  let pos = 0;
  for await (const key of keys) {
    rec.set(key.subarray(0, 16), 0);
    putU64(rec, 16, pos++);
    await s1.add(rec);
  }
  if (pos !== count) throw new Error("tile list changed while reading");
  const s2 = new ExternalSorter({ dir, recSize: 16, keySize: 8, memory });
  let prevKey: Buffer | undefined, first = 0;
  const out = Buffer.alloc(16);
  for await (const r of s1.finish()) {
    const p = getU64(r, 16);
    if (prevKey && prevKey.compare(r, 0, 16) === 0) {
      putU64(out, 0, p);
      putU64(out, 8, first);
      await s2.add(out);
    } else {
      prevKey = Buffer.from(r.subarray(0, 16));
      first = p;
    }
  }
  for await (const r of s2.finish()) yield [getU64(r, 0), getU64(r, 8)];
}

export interface PackTilesParams extends Codec {
  /** file of TILE_REC records in ascending id order */
  orderFile: string;
  count: number;
  /** read the bytes of a tile: (src, offset, length) */
  read(src: number, offset: number, length: number): Promise<Uint8Array>;
  /** content: hash of the bytes. location: same src/offset/length. none: store every tile. */
  dedupe: "content" | "location" | "none";
  dir: string;
  memory: number;
  maxRootBytes: number;
  leafSize?: number;
  inMemoryEntries?: number;
}

export interface PackedTiles extends DirResult {
  dataFile: string;
  dataLength: number;
  numTiles: number;
  numContents: number;
}

export async function packTiles(p: PackTilesParams): Promise<PackedTiles> {
  const dups = p.dedupe === "none" ? undefined : findDuplicates(p.dir, p.memory, p.count, (async function* () {
    const key = Buffer.alloc(16);
    for await (const r of readRecords(p.orderFile, TILE_REC, p.count)) {
      if (p.dedupe === "content") {
        const bytes = await p.read(r.readUInt32BE(8), getU64(r, 16), r.readUInt32BE(12));
        yield createHash("sha256").update(bytes).digest().subarray(0, 16);
      } else {
        key.fill(0);
        key.writeUInt32BE(r.readUInt32BE(8), 0);
        key.writeUInt32BE(r.readUInt32BE(12), 4);
        putU64(key, 8, getU64(r, 16));
        yield key;
      }
    }
  })());
  const dupIt = dups?.[Symbol.asyncIterator]();
  let nextDup = dupIt ? (await dupIt.next()).value as [number, number] | undefined : undefined;

  const dataFile = path.join(p.dir, "data.bin");
  const data = new BufWriter(await fs.open(dataFile, "w"));
  const locs = new BufWriter(await fs.open(path.join(p.dir, "locs.bin"), "w+")); // [offset u64, length u64] per tile
  const dirs = new DirBuilder({ ...p, estEntries: p.count });
  const loc = Buffer.alloc(16);
  let cur: Entry | undefined, contents = 0, pos = 0, lastId = -1;
  try {
    for await (const r of readRecords(p.orderFile, TILE_REC, p.count)) {
      const id = getU64(r, 0), src = r.readUInt32BE(8), length = r.readUInt32BE(12), offset = getU64(r, 16);
      if (id <= lastId) throw new Error(`tile ${id} is not after ${lastId} (duplicate or unsorted)`);
      lastId = id;
      let at: number;
      if (nextDup && nextDup[0] === pos) {
        const first = await locs.read(nextDup[1] * 16, 16);
        at = getU64(first, 0);
        if (getU64(first, 8) !== length) throw new Error("two different tiles have the same key (hash collision?)");
        nextDup = (await dupIt!.next()).value as [number, number] | undefined;
      } else {
        const bytes = await p.read(src, offset, length);
        if (bytes.length !== length) throw new Error(`short read of tile ${id}`);
        at = data.pos;
        await data.write(bytes);
        contents++;
      }
      putU64(loc, 0, at);
      putU64(loc, 8, length);
      await locs.write(loc);
      if (cur && cur.offset === at && cur.length === length && cur.tileId + cur.runLength === id) cur.runLength++;
      else {
        if (cur) await dirs.add(cur);
        cur = { tileId: id, offset: at, length, runLength: 1 };
      }
      pos++;
    }
    if (cur) await dirs.add(cur);
    await data.flush();
  } finally {
    await data.fh.close();
    await locs.fh.close();
    await fs.rm(path.join(p.dir, "locs.bin"), { force: true });
  }
  const d = await dirs.finish();
  return { ...d, dataFile, dataLength: data.pos, numTiles: pos, numContents: contents };
}

/** Write `parts` one after the other into `output`; a part is bytes or a file to copy. */
export async function assemble(output: string, parts: (Uint8Array | { file: string; length: number })[]): Promise<void> {
  // written beside the output and renamed when complete: a failure leaves no broken file and keeps the old one
  const partial = `${output}.partial-${process.pid}-${Date.now().toString(36)}`;
  try {
    await writeParts(partial, parts);
    await fs.rename(partial, output);
  } catch (e) {
    await fs.rm(partial, { force: true });
    throw e;
  }
}

async function writeParts(file: string, parts: (Uint8Array | { file: string; length: number })[]): Promise<void> {
  const out = await fs.open(file, "w");
  try {
    const buf = Buffer.allocUnsafe(4 << 20);
    for (const part of parts) {
      if (part instanceof Uint8Array) { await out.write(part); continue; }
      const src = await fs.open(part.file, "r");
      try {
        for (let pos = 0; pos < part.length; ) {
          const { bytesRead } = await src.read(buf, 0, Math.min(buf.length, part.length - pos), pos);
          if (!bytesRead) throw new Error(`${part.file} ended early`);
          await out.write(buf, 0, bytesRead);
          pos += bytesRead;
        }
      } finally { await src.close(); }
    }
    await out.sync();
  } finally { await out.close(); }
}
