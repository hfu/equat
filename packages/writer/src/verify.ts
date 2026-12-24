import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { tileIdToFaceIxIy } from "@equat/core";
import { open } from "@equat/reader";
import { ExternalSorter } from "./extsort.js";
import { PmtilesFile } from "./pmtilesFace.js";
import { checkTile, listBundle } from "./bundle.js";
import { ManifestRow, parseManifestLine, rowKey, rowToLine, sha256 } from "./util.js";

/** Hash of every addressed tile (stored bytes), in TileID order, one at a time. */
export async function* equatRows(input: string): AsyncGenerator<ManifestRow> {
  const ar = await open(input);
  try {
    let lastOffset = -1, lastHash = "";
    for await (const t of ar.tiles()) {
      if (t.offset !== lastOffset) {
        lastHash = sha256((await ar.getTileById(t.tileId))!);
        lastOffset = t.offset;
      }
      yield { face: t.face, order: t.order, ix: t.ix, iy: t.iy, sha256: lastHash, bytes: t.length };
    }
  } finally {
    await ar.close();
  }
}

/** Hash of every tile of a 12-file bundle directory, parts included (archive by archive, in the files' own order). */
export async function* dirRows(dir: string): AsyncGenerator<ManifestRow> {
  const bundle = await listBundle(dir);
  for (const a of bundle.archives) {
    const file = await PmtilesFile.open(a.path);
    try {
      for await (const t of file.tiles()) {
        checkTile(bundle, a, t);
        const b = await file.tileBytes(t);
        yield { face: a.face, order: t.z, ix: t.x, iy: t.y, sha256: sha256(b), bytes: b.length };
      }
    } finally {
      await file.close();
    }
  }
}

export async function* tsvRows(file: string): AsyncGenerator<ManifestRow> {
  const rl = readline.createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  for await (const line of rl) {
    const r = parseManifestLine(line);
    if (r) yield r;
  }
}

async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of it) out.push(x);
  return out;
}

/** Small bundles only: all rows in memory. */
export const manifestOf = (input: string): Promise<ManifestRow[]> => collect(equatRows(input));
export async function manifestOfDir(dir: string): Promise<ManifestRow[]> {
  return (await collect(dirRows(dir))).sort((a, b) => (a.face - b.face) || (a.order - b.order) || (a.ix - b.ix) || (a.iy - b.iy));
}
export const manifestText = (rows: ManifestRow[]): string => "# face\torder\tix\tiy\tsha256\tbytes\n" + rows.map(rowToLine).join("\n") + "\n";

const REC = 48; // face u8 | order u8 | ix u32 | iy u32 | sha256 32 | bytes u32 | pad 2

async function sortRows(rows: AsyncIterable<ManifestRow>, dir: string, memory: number): Promise<AsyncGenerator<ManifestRow>> {
  const s = new ExternalSorter({ dir, recSize: REC, keySize: 10, memory });
  const rec = Buffer.alloc(REC);
  for await (const r of rows) {
    rec.fill(0);
    rec.writeUInt8(r.face, 0); rec.writeUInt8(r.order, 1); rec.writeUInt32BE(r.ix, 2); rec.writeUInt32BE(r.iy, 6);
    Buffer.from(r.sha256, "hex").copy(rec, 10);
    rec.writeUInt32BE(r.bytes, 42);
    await s.add(rec);
  }
  return (async function* () {
    for await (const b of s.finish()) {
      yield { face: b.readUInt8(0), order: b.readUInt8(1), ix: b.readUInt32BE(2), iy: b.readUInt32BE(6), sha256: b.subarray(10, 42).toString("hex"), bytes: b.readUInt32BE(42) };
    }
  })();
}

/** Compare two row streams without holding them in memory (both are sorted on disk by tile). */
export async function compareRows(actual: AsyncIterable<ManifestRow>, expected: AsyncIterable<ManifestRow>, problems: string[], opts: { tmpDir?: string; memory?: number; maxProblems?: number } = {}): Promise<void> {
  const dir = await fs.mkdtemp(path.join(opts.tmpDir ?? os.tmpdir(), "equat-cmp-"));
  const max = opts.maxProblems ?? 50;
  let extra = 0, missing = 0, differ = 0;
  const note = (kind: string, r: ManifestRow, counter: "e" | "m" | "d") => {
    if (counter === "e") extra++; else if (counter === "m") missing++; else differ++;
    if (extra + missing + differ <= max) problems.push(`${kind} ${rowKey(r)}`);
  };
  try {
    const mem = Math.max(1 << 20, (opts.memory ?? 32 << 20) / 2);
    const a = (await sortRows(actual, dir, mem))[Symbol.asyncIterator]();
    const b = (await sortRows(expected, dir, mem))[Symbol.asyncIterator]();
    let x = await a.next(), y = await b.next();
    const cmp = (p: ManifestRow, q: ManifestRow) => (p.face - q.face) || (p.order - q.order) || (p.ix - q.ix) || (p.iy - q.iy);
    while (!x.done || !y.done) {
      if (y.done) { note("extra tile", x.value, "e"); x = await a.next(); }
      else if (x.done) { note("missing tile", y.value, "m"); y = await b.next(); }
      else {
        const c = cmp(x.value, y.value);
        if (c < 0) { note("extra tile", x.value, "e"); x = await a.next(); }
        else if (c > 0) { note("missing tile", y.value, "m"); y = await b.next(); }
        else {
          if (x.value.sha256 !== y.value.sha256 || x.value.bytes !== y.value.bytes) note("differs:", x.value, "d");
          x = await a.next(); y = await b.next();
        }
      }
    }
    const n = extra + missing + differ;
    if (n > max) problems.push(`... and ${n - max} more (extra ${extra}, missing ${missing}, differing ${differ})`);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

export interface VerifyResult {
  ok: boolean;
  problems: string[];
  tiles: number;
}

/** Structure checks, plus optional comparison with a 12-file directory or a manifest file. Memory use is bounded. */
export async function verify(input: string, opts: { against?: string; manifest?: string; tmpDir?: string; memory?: number } = {}): Promise<VerifyResult> {
  const problems: string[] = [];
  const dir = await fs.mkdtemp(path.join(opts.tmpDir ?? os.tmpdir(), "equat-verify-"));
  const ar = await open(input);
  let tiles = 0;
  try {
    const h = ar.header;
    problems.push(...ar.warnings.map((w) => `warning: ${w}`));
    let last = -1, entries = 0, faceMask = 0, minOrder = 99, maxOrder = 0;
    const contents = new ExternalSorter({ dir, recSize: 16, keySize: 16, memory: Math.max(1 << 20, (opts.memory ?? 32 << 20) / 2) });
    const rec = Buffer.alloc(16);
    for await (const e of ar.entries()) {
      entries++;
      if (e.tileId <= last) problems.push(`entry ${e.tileId} is not after ${last}`);
      if (e.runLength < 1) problems.push(`entry ${e.tileId} has runLength 0 in a leaf`);
      if (e.offset + e.length > h.dataLength) problems.push(`entry ${e.tileId} reaches past the tile data`);
      last = e.tileId + e.runLength - 1;
      rec.writeUInt32BE(Math.floor(e.offset / 4294967296), 0); rec.writeUInt32BE(e.offset % 4294967296, 4);
      rec.writeUInt32BE(Math.floor(e.length / 4294967296), 8); rec.writeUInt32BE(e.length % 4294967296, 12);
      await contents.add(rec);
      tiles += e.runLength;
      for (const id of [e.tileId, last]) {
        const c = tileIdToFaceIxIy(id);
        faceMask |= 1 << c.face;
        minOrder = Math.min(minOrder, c.order);
        maxOrder = Math.max(maxOrder, c.order);
      }
    }
    let distinct = 0, prev: Buffer | undefined;
    for await (const r of contents.finish()) {
      if (!prev || prev.compare(r) !== 0) { distinct++; prev = Buffer.from(r); }
    }
    if (tiles !== h.numAddressedTiles) problems.push(`header says ${h.numAddressedTiles} addressed tiles, found ${tiles}`);
    if (entries !== h.numTileEntries) problems.push(`header says ${h.numTileEntries} entries, found ${entries}`);
    if (distinct !== h.numTileContents) problems.push(`header says ${h.numTileContents} contents, found ${distinct}`);
    if (faceMask !== h.faceMask) problems.push(`face mask ${h.faceMask} does not match tiles (${faceMask})`);
    if (tiles && (minOrder !== h.minOrder || maxOrder !== h.maxOrder)) problems.push(`order range ${h.minOrder}..${h.maxOrder} does not match tiles (${minOrder}..${maxOrder})`);
    if (opts.against || opts.manifest) {
      await compareRows(equatRows(input), opts.against ? dirRows(opts.against) : tsvRows(opts.manifest!), problems, { tmpDir: dir, memory: opts.memory });
    }
  } finally {
    await ar.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
  return { ok: !problems.some((p) => !p.startsWith("warning:")), problems, tiles };
}
