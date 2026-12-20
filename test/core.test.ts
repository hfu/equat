import { describe, expect, it } from "vitest";
import zlib from "node:zlib";
import { bytesToHeader } from "pmtiles";
import { HEADER_LENGTH, buildDirectories, deserializeDirectory, readHeader, serializeDirectory, writeHeader } from "@equat/core";
import type { Entry } from "@equat/core";

const sample = {
  rootOffset: 144, rootLength: 100, metadataOffset: 244, metadataLength: 50, leafOffset: 294, leafLength: 0,
  dataOffset: 294, dataLength: 2 ** 33 + 5, numAddressedTiles: 7, numTileEntries: 6, numTileContents: 5,
  clustered: true, internalCompression: 2, tileCompression: 2, tileType: 6, minOrder: 4, maxOrder: 12,
  minLon: -180, minLat: -85.5, maxLon: 179.9999999, maxLat: 90, centerOrder: 4, centerLon: 12.5, centerLat: -45.25, faceMask: 0b100000000101
};

describe("header", () => {
  it("is 144 bytes and round-trips", () => {
    const b = writeHeader(sample);
    expect(b.length).toBe(HEADER_LENGTH);
    expect(Array.from(b.subarray(0, 8))).toEqual([0x65, 0x71, 0x75, 0x61, 0x74, 0, 0, 1]);
    const h = readHeader(b);
    expect(h).toMatchObject({ ...sample, version: 1, reservedNonZero: false });
  });
  it("rejects wrong magic, bytes 5-6 and unknown version", () => {
    const b = writeHeader(sample);
    expect(() => readHeader(Uint8Array.from(b, (v, i) => (i === 0 ? 0x50 : v)))).toThrow(/magic/);
    expect(() => readHeader(Uint8Array.from(b, (v, i) => (i === 5 ? 1 : v)))).toThrow(/magic/);
    expect(() => readHeader(Uint8Array.from(b, (v, i) => (i === 7 ? 2 : v)))).toThrow(/version/);
  });
  it("flags non-zero reserved bytes", () => {
    const b = writeHeader(sample);
    b[143] = 1;
    expect(readHeader(b).reservedNonZero).toBe(true);
  });
  it("can be read by pmtiles' bytesToHeader (first 127 bytes), which this project relies on", () => {
    const b = writeHeader(sample);
    const h = bytesToHeader(b.slice(0, 127).buffer as ArrayBuffer);
    expect(h.rootDirectoryOffset).toBe(144);
    expect(h.tileDataLength).toBe(2 ** 33 + 5);
    expect(h.numAddressedTiles).toBe(7);
    expect(h.tileType).toBe(6);
    expect(h.minZoom).toBe(4);
    expect(h.maxZoom).toBe(12);
    expect(h.centerLat).toBeCloseTo(-45.25);
  });
});

describe("directory", () => {
  const entries: Entry[] = [
    { tileId: 0, offset: 0, length: 10, runLength: 1 },
    { tileId: 5, offset: 10, length: 7, runLength: 3 },
    { tileId: 9, offset: 0, length: 10, runLength: 1 }, // shared content
    { tileId: 2 ** 40, offset: 17, length: 3, runLength: 1 }
  ];
  it("round-trips", () => {
    expect(deserializeDirectory(serializeDirectory(entries))).toEqual(entries);
  });
  it("splits into leaves when the root is too big, and the root fits", () => {
    const many: Entry[] = [];
    let off = 0;
    for (let i = 0; i < 200000; i++) {
      const len = 100 + ((Math.imul(i, 2654435761) >>> 8) % 5000);
      many.push({ tileId: i * 5 + (i % 5), offset: off, length: len, runLength: 1 });
      off += len;
    }
    const d = buildDirectories(many, (b) => zlib.gzipSync(b), 16384 - HEADER_LENGTH);
    expect(d.numLeaves).toBeGreaterThan(0);
    expect(d.root.length).toBeLessThanOrEqual(16240);
    const root = deserializeDirectory(zlib.gunzipSync(d.root));
    expect(root.every((e) => e.runLength === 0)).toBe(true);
    const back: Entry[] = [];
    for (const r of root) back.push(...deserializeDirectory(zlib.gunzipSync(d.leaves.subarray(r.offset, r.offset + r.length))));
    expect(back).toEqual(many);
  });
});
