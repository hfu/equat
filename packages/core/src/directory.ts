import { readVarint } from "pmtiles";
import { ByteWriter } from "./varint.js";

/** Same shape as a PMTiles v3 directory entry. runLength 0 means "offset/length point to a leaf directory". */
export interface Entry {
  tileId: number;
  offset: number;
  length: number;
  runLength: number;
}

/** PMTiles v3 appendix A.2 encoding (identical in equat). Input must be sorted by tileId. */
export function serializeDirectory(entries: Entry[]): Uint8Array {
  const w = new ByteWriter();
  w.varint(entries.length);
  let last = 0;
  for (const e of entries) {
    w.varint(e.tileId - last);
    last = e.tileId;
  }
  for (const e of entries) w.varint(e.runLength);
  for (const e of entries) w.varint(e.length);
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    const prev = entries[i - 1];
    w.varint(i > 0 && prev && e.offset === prev.offset + prev.length ? 0 : e.offset + 1);
  }
  return w.bytes();
}

export function deserializeDirectory(bytes: Uint8Array): Entry[] {
  const p = { buf: bytes, pos: 0 };
  const n = readVarint(p);
  const entries: Entry[] = new Array(n);
  let last = 0;
  for (let i = 0; i < n; i++) {
    last += readVarint(p);
    entries[i] = { tileId: last, offset: 0, length: 0, runLength: 1 };
  }
  for (let i = 0; i < n; i++) entries[i]!.runLength = readVarint(p);
  for (let i = 0; i < n; i++) entries[i]!.length = readVarint(p);
  for (let i = 0; i < n; i++) {
    const v = readVarint(p);
    entries[i]!.offset = v === 0 && i > 0 ? entries[i - 1]!.offset + entries[i - 1]!.length : v - 1;
  }
  return entries;
}

export interface Directories {
  root: Uint8Array;
  leaves: Uint8Array;
  numLeaves: number;
}

/**
 * Build the (compressed) root directory and leaf directories.
 * If everything fits in `rootBudget` bytes, there are no leaves. Otherwise the leaf size grows until the root fits.
 */
export function buildDirectories(entries: Entry[], compress: (b: Uint8Array) => Uint8Array, rootBudget: number): Directories {
  const whole = compress(serializeDirectory(entries));
  if (whole.length <= rootBudget) return { root: whole, leaves: new Uint8Array(0), numLeaves: 0 };
  let leafSize = 4096;
  for (;;) {
    const rootEntries: Entry[] = [];
    const parts: Uint8Array[] = [];
    let total = 0;
    for (let i = 0; i < entries.length; i += leafSize) {
      const chunk = entries.slice(i, i + leafSize);
      const c = compress(serializeDirectory(chunk));
      rootEntries.push({ tileId: chunk[0]!.tileId, offset: total, length: c.length, runLength: 0 });
      parts.push(c);
      total += c.length;
    }
    const root = compress(serializeDirectory(rootEntries));
    if (root.length <= rootBudget) {
      const leaves = new Uint8Array(total);
      let o = 0;
      for (const part of parts) {
        leaves.set(part, o);
        o += part.length;
      }
      return { root, leaves, numLeaves: parts.length };
    }
    leafSize = Math.ceil(leafSize * 1.2);
  }
}
