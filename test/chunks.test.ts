/** What bake writes must not depend on how the job was split into chunks, or how far around it was read. */
import { describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { open } from "@equat/reader";
import { HEADER_LENGTH, readHeader, writeHeader } from "@equat/core";
import { bake, type BakeOptions } from "../packages/bake/src/bake.js";
import { encodeCell, type OutLayer } from "../packages/bake/src/encode.js";
import { decodeSourceTile } from "../packages/bake/src/decode.js";
import { clipRingToBox, orientRings, type Pt } from "../packages/bake/src/geom.js";
import { canonPolygon } from "../packages/bake/src/canon.js";
import { newStitchStats, stitchPolygons } from "../packages/bake/src/stitch.js";
import { verifyBake } from "../packages/bake/src/verify.js";
import { assemble } from "../packages/writer/src/tilepack.js";
import { TileFetcher, type TileSource } from "../packages/bake/src/source.js";

const E = 4096, lat = 43.06;
const tileX = (lon: number, z: number) => Math.floor(((lon + 180) / 360) * 2 ** z);
const tileY = (la: number, z: number) => {
  const r = (la * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z);
};
const source = (get: (z: number, x: number, y: number) => OutLayer[]): TileSource =>
  ({ format: "mlt", describe: "synthetic", async close() {}, async get(z, x, y) { const l = get(z, x, y); return l.length ? encodeCell(l) : null; } });

async function withDir(run: (dir: string) => Promise<void>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "equat-chunks-test-"));
  const epoch = process.env.SOURCE_DATE_EPOCH;
  process.env.SOURCE_DATE_EPOCH = "1700000000";
  try { await run(dir); } finally {
    if (epoch === undefined) delete process.env.SOURCE_DATE_EPOCH; else process.env.SOURCE_DATE_EPOCH = epoch;
    await fs.rm(dir, { recursive: true, force: true });
  }
}
async function layersOf(file: string) {
  const a = await open(file);
  try {
    const out: ReturnType<typeof decodeSourceTile> = [];
    for await (const e of a.entries()) out.push(...decodeSourceTile((await a.getTileById(e.tileId, { decompress: true }))!, "mlt"));
    return out;
  } finally { await a.close(); }
}

describe("a building longer than the ring around a chunk", () => {
  const z = 16, lon0 = 141.3437;
  const gx0 = tileX(lon0, z) * E, gy0 = tileY(lat, z) * E + 1000;
  const long: Pt[] = [[gx0, gy0], [gx0 + 23000, gy0], [gx0 + 23000, gy0 + 370], [gx0, gy0 + 370]]; // 5.6 tiles long
  const src = source((zz, x, y) => {
    if (zz !== z) return [];
    const c = clipRingToBox(long, x * E, y * E, (x + 1) * E, (y + 1) * E);
    return c ? [{ name: "BldA", extent: E, features: [{ type: "polygon", parts: [c.map(([a, b]) => [a - x * E, b - y * E] as Pt)], props: { k: 1 } }] }] : [];
  });
  const common = { source: "synthetic", sourceOverride: src, bboxes: [[lon0 - 0.02, lat - 0.02, lon0 + 0.05, lat + 0.02]], orders: [13], zOffset: 3 } as Omit<BakeOptions, "output">;

  it("is read to its ends and written once, with the same file whatever the chunks", async () => {
    await withDir(async (dir) => {
      const files: Buffer[] = [];
      for (const [name, how] of [["whole", {}], ["split", { splitOrder: 12 }], ["budget", { chunkTiles: 9 }]] as const) {
        const file = path.join(dir, `${name}.equat`);
        const stats = await bake({ ...common, ...how, output: file, tmpDir: dir });
        expect(stats.jobs[13].wholeAtRangeEdge).toBe(0);
        if (name !== "whole") expect(stats.jobs[13].chunks).toBeGreaterThan(1);
        if (name === "budget") expect(stats.jobs[13].fetch.wholeExtraTiles).toBeGreaterThan(0);
        const buildings = (await layersOf(file)).flatMap((l) => l.features);
        expect(buildings).toHaveLength(1);
        const xs = buildings[0]!.parts.flat().map((p) => p[0]);
        // 2.5 km in the extent of a cell of order 13 (about 700 m): it sticks far out on both sides
        expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(4096);
        files.push(await fs.readFile(file));
      }
      expect(files[1]!.equals(files[0]!)).toBe(true);
      expect(files[2]!.equals(files[0]!)).toBe(true);
    });
  }, 60000);
});

describe("feature order", () => {
  it("does not depend on which tiles were read", async () => {
    const z = 13, lon = 141.36, tx = tileX(lon, z), ty = tileY(lat, z);
    const sq = (x: number, k: string) => ({ type: "polygon" as const, parts: [[[x, 1000], [x + 200, 1000], [x + 200, 1200], [x, 1200]] as Pt[]], props: { k } });
    // the tile far to the west, read only by the wider bake, also has a "P": it would put P before Q
    const src = source((zz, x, y) => zz !== z || y !== ty ? [] : x === tx ? [{ name: "WA", extent: E, features: [sq(1000, "Q"), sq(1600, "P")] }] : x === tx - 3 ? [{ name: "WA", extent: E, features: [sq(1000, "P")] }] : []);
    await withDir(async (dir) => {
      const tiles: Map<number, string>[] = [];
      for (const [i, west] of [lon - 0.02, lon - 0.25].entries()) {
        const file = path.join(dir, `${i}.equat`);
        await bake({ source: "synthetic", sourceOverride: src, output: file, bboxes: [[west, lat - 0.02, lon + 0.02, lat + 0.02]], orders: [11], zOffset: 2, tmpDir: dir });
        const a = await open(file), m = new Map<number, string>();
        try { for await (const e of a.entries()) m.set(e.tileId, Buffer.from((await a.getTileById(e.tileId))!).toString("base64")); } finally { await a.close(); }
        tiles.push(m);
      }
      const shared = [...tiles[0]!.keys()].filter((id) => tiles[1]!.has(id));
      expect(shared.length).toBeGreaterThan(0);
      for (const id of shared) expect(tiles[1]!.get(id)).toBe(tiles[0]!.get(id));
    });
  });

  it("canonPolygon starts every ring at its lowest vertex and sorts holes and polygons", () => {
    const a: Pt[] = [[10, 10], [20, 10], [20, 20], [10, 20]], h1: Pt[] = [[12, 12], [12, 14], [14, 14]], h2: Pt[] = [[15, 15], [15, 17], [17, 17]];
    const b: Pt[] = [[30, 10], [40, 10], [40, 20]];
    const turn = (r: Pt[]) => [...r.slice(2), ...r.slice(0, 2)];
    expect(canonPolygon([turn(b), turn(a), turn(h2), turn(h1)])).toEqual([a, h1, h2, b]);
  });
});

describe("one bad source ring", () => {
  it("does not keep the joined pieces around it apart", () => {
    const strip: Pt[] = [[20, 20], [380, 20], [380, 60], [20, 60]];
    const bowTie: Pt[] = [[240, 60], [340, 30], [230, 60], [390, 60]]; // crosses itself
    const frags = [];
    for (let t = 0; t < 4; t++) for (const p of [strip, bowTie]) {
      const c = clipRingToBox(orientRings([p])[0]!, t * 100, 0, (t + 1) * 100, 100);
      if (c) frags.push({ rings: [c] });
    }
    const st = newStitchStats();
    const out = stitchPolygons(frags, st, { extent: 100, range: [0, 0, 400, 100], layer: "t" }, {});
    expect(st.failedGroups).toBe(0);
    expect(out.filter((f) => f.rings[0]!.some(([x]) => x === 20))[0]!.rings[0]!.some(([x]) => x === 200)).toBe(true);
  });
});

describe("nothing is left out or left broken without a word", () => {
  const z = 13, lon = 141.36, tx = tileX(lon, z), ty = tileY(lat, z);
  const layers: OutLayer[] = [{ name: "WA", extent: E, features: [{ type: "polygon", parts: [[[1000, 1000], [1200, 1000], [1200, 1200], [1000, 1200]]], props: { k: 1 } }] }];
  const bboxes: [number, number, number, number][] = [[lon - 0.02, lat - 0.02, lon + 0.02, lat + 0.02]];
  const only = (zoom: number) => source((zz, x, y) => (zz === zoom && x === tx && y === ty ? layers : []));

  it("a tile is read even when the coarser tile above it is missing", async () => {
    await withDir(async (dir) => {
      const file = path.join(dir, "a.equat");
      // nothing at the zoom of order 10, so its descendants used to be skipped when order 10 was also baked
      const src = source((zz, x, y) => (zz === z && x === tx && y === ty) || (zz === z - 1 && x !== tx >> 1) ? layers : []);
      await bake({ source: "synthetic", sourceOverride: src, output: file, bboxes, orders: [10, 11], zOffset: 2, tmpDir: dir });
      const a = await open(file);
      try {
        let order11 = 0;
        for await (const t of a.tiles()) if (t.order === 11) order11++;
        expect(order11).toBeGreaterThan(0);
      } finally { await a.close(); }
    });
  });

  it("a zoom outside the source, or an order with no source tile, stops the bake and keeps the old file", async () => {
    await withDir(async (dir) => {
      const file = path.join(dir, "a.equat");
      await fs.writeFile(file, "old");
      const common = { source: "synthetic", output: file, bboxes, zOffset: 2, tmpDir: dir };
      await expect(bake({ ...common, sourceOverride: { ...only(z), minZoom: 5, maxZoom: 12 }, orders: [11] })).rejects.toThrow(/zoom 5\.\.12/);
      await expect(bake({ ...common, sourceOverride: only(z), orders: [10, 11] })).rejects.toThrow(/no tile at zoom 12/);
      expect(await fs.readFile(file, "utf8")).toBe("old");
    });
  });

  it("bake-verify fails on wrong orders and tile counts", async () => {
    await withDir(async (dir) => {
      const file = path.join(dir, "a.equat");
      await bake({ source: "synthetic", sourceOverride: only(z), output: file, bboxes, orders: [11], zOffset: 2, tmpDir: dir });
      expect((await verifyBake(file)).ok).toBe(true);
      const good = await fs.readFile(file);
      const header = readHeader(good.subarray(0, HEADER_LENGTH));
      for (const [change, failing] of [
        [{ maxOrder: 12 }, ["orders", "order-tiles"]],
        [{ numAddressedTiles: header.numAddressedTiles + 1 }, ["tile-count"]]
      ] as const) {
        const bad = Buffer.from(good);
        bad.set(writeHeader({ ...header, ...change }), 0);
        await fs.writeFile(file, bad);
        const v = await verifyBake(file);
        expect(v.ok).toBe(false);
        for (const name of failing) expect(v.lines.some((l) => l.startsWith(`FAIL ${name}:`))).toBe(true);
      }
    });
  });

  it("assemble keeps the old file and leaves nothing behind when it fails", async () => {
    await withDir(async (dir) => {
      const out = path.join(dir, "o.bin"), part = path.join(dir, "part.bin");
      await fs.writeFile(out, "old");
      await fs.writeFile(part, "abc");
      await expect(assemble(out, [new Uint8Array([1, 2]), { file: part, length: 10 }])).rejects.toThrow(/ended early/);
      expect(await fs.readFile(out, "utf8")).toBe("old");
      expect((await fs.readdir(dir)).sort()).toEqual(["o.bin", "part.bin"]);
      await assemble(out, [{ file: part, length: 3 }]);
      expect(await fs.readFile(out, "utf8")).toBe("abc");
    });
  });
});

describe("TileFetcher", () => {
  it("forgets missing tiles too when a chunk is done", async () => {
    let calls = 0;
    const f = new TileFetcher({ format: "mlt", describe: "synthetic", async close() {}, async get() { calls++; return null; } });
    await f.many([[3, 1, 1]]);
    await f.many([[3, 1, 1]]);
    expect(calls).toBe(1);
    f.release();
    await f.many([[3, 1, 1]]);
    expect(calls).toBe(2);
  });
});

describe("a source layer with an extent far beyond any tile grid", () => {
  // GSI's z8/224/113 has extent 2^24 where every other tile of z8 has 4096
  it("is scaled to 4096 and gives the same file as if it had been 4096", async () => {
    const z = 13, lon = 141.36, tx = tileX(lon, z), ty = tileY(lat, z), big = 4096 * E;
    const rect = (x0: number, x1: number, k: number) => ({ type: "polygon" as const, parts: [[[x0, 1000 * k], [x1, 1000 * k], [x1, 1200 * k], [x0, 1200 * k]] as Pt[]], props: { n: "sea" } });
    const src = (k: number) => source((zz, x, y) => zz !== z || y !== ty ? []
      : x === tx ? [
        { name: "WA", extent: E * k, features: [rect(3000 * k, (E + 80) * k, k)] },
        // one unit inside the far edge of the tile: scaling must not move it out of the tile
        { name: "Anno", extent: E * k, features: [{ type: "point", parts: [[[E * k - 1, 2000 * k]]] as Pt[][], props: { n: "a" } }] }
      ]
      : x === tx + 1 ? [{ name: "WA", extent: E, features: [{ ...rect(-80, 500, 1) }] }] : []);
    await withDir(async (dir) => {
      const files: Buffer[] = [];
      for (const [name, k] of [["plain", 1], ["big", big / E]] as const) {
        const file = path.join(dir, `${name}.equat`);
        const stats = await bake({ source: "synthetic", sourceOverride: src(k), output: file, bboxes: [[lon - 0.02, lat - 0.02, lon + 0.07, lat + 0.02]], orders: [11], zOffset: 2, tmpDir: dir });
        expect(stats.rescaledExtent).toEqual(k === 1 ? [] : [`13/${tx}/${ty} Anno ${big}`, `13/${tx}/${ty} WA ${big}`]);
        expect((await layersOf(file)).some((l) => l.name === "Anno")).toBe(true);
        files.push(await fs.readFile(file));
      }
      expect(files[1]!.equals(files[0]!)).toBe(true);
    });
  }, 60000);
});
