import { decodeSourceTile } from "../packages/bake/src/decode.js";
import { describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHook } from "node:async_hooks";
import { gzipSync } from "node:zlib";
import { Compression, TileType, zxyToTileId } from "pmtiles";
import { manifestOf, manifestText, tileRecord, writePmtilesFile } from "@equat/writer";
import { decodeTile, encodeTile } from "@maplibre/mlt";
import { open } from "@equat/reader";
import { Healpix, cellBlocksInBbox, cellsInBbox } from "../packages/bake/src/healpix.js";
import { area2, clipRingToBox, clipLineToBox, type Pt } from "../packages/bake/src/geom.js";
import { newStitchStats, stitchLines, stitchPolygons } from "../packages/bake/src/stitch.js";
import { encodeCell } from "../packages/bake/src/encode.js";
import { assignWhole } from "../packages/bake/src/assign.js";
import { bake } from "../packages/bake/src/bake.js";
import { verifyBake } from "../packages/bake/src/verify.js";

const rnd = (() => { let s = 12345; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); })();

describe("healpix", () => {
  for (const lat of ["authalic", "geodetic"] as const) {
    it(`${lat}: lon/lat -> face xy -> lon/lat, and cells hold their own centre`, () => {
      const hp = new Healpix(lat);
      let worst = 0;
      for (let i = 0; i < 5000; i++) {
        const lon = rnd() * 360 - 180, la = (Math.asin(rnd() * 2 - 1) * 180) / Math.PI;
        const { face, x, y } = hp.lonLatToXYF(lon, la);
        expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThan(1);
        const p = hp.xyfToLonLat(face, x, y);
        let dl = Math.abs(p[0]! - lon); if (dl > 180) dl = 360 - dl;
        worst = Math.max(worst, dl * Math.cos((la * Math.PI) / 180), Math.abs(p[1]! - la));
        const n = hp.lonLatToNest(lon, la, 9);
        const c = hp.cellOf(9, n);
        const mid = hp.xyfToLonLat(c.face, (c.ix + 0.5) / 512, (c.iy + 0.5) / 512);
        expect(hp.lonLatToNest(mid[0]!, mid[1]!, 9)).toBe(n);
      }
      expect(worst).toBeLessThan(1e-9);
    });
  }
  it("bake makes nothing on another latitude", async () => {
    await expect(bake({ source: "none", output: "none.equat", bboxes: [[0, 0, 1, 1]], orders: [1], lat: "geodetic" as "authalic" })).rejects.toThrow(/"geodetic" is not EqualTiles/);
  });
  it("authalic latitude of 45 degrees is a little less than 45 (WGS84)", () => {
    const hp = new Healpix("authalic");
    const phi = Math.asin(hp.zOf(45)) * 180 / Math.PI;
    expect(phi).toBeGreaterThan(44.8); expect(phi).toBeLessThan(44.9);
    expect(hp.latOf(hp.zOf(45))).toBeCloseTo(45, 10);
  });
  it("cellsInBbox finds the cell of every point of the box", () => {
    const hp = new Healpix("authalic");
    const box: [number, number, number, number] = [141.3, 43.0, 141.4, 43.1];
    const cells = new Set(cellsInBbox(hp, box, 12));
    for (let i = 0; i < 2000; i++) expect(cells.has(hp.lonLatToNest(141.3 + rnd() * 0.1, 43 + rnd() * 0.1, 12))).toBe(true);
  });
});

describe("cell blocks", () => {
  it("cellBlocksInBbox gives exactly the cells of cellsInBbox, each once, whatever the block height", () => {
    const hp = new Healpix("authalic", "GRS80");
    const boxes: [number, number, number, number][] = [[141.3, 43.0, 141.4, 43.1], [139.6, 35.55, 139.9, 35.8], [143.9, 44.1, 144.3, 44.2]];
    for (const box of boxes) for (const order of [9, 12, 14]) {
      const want = cellsInBbox(hp, box, order);
      for (const rows of [8, 9, 33, undefined]) {
        const got: number[] = [];
        for (const b of cellBlocksInBbox(hp, box, order, rows)) got.push(...b);
        expect(got.length).toBe(want.length);
        expect(new Set(got).size).toBe(got.length);
        expect([...got].sort((a, b) => a - b)).toEqual(want);
      }
    }
  });
});

describe("clipping and stitching", () => {
  it("a segment cut from either side gets the same point", () => {
    const a: Pt = [3, 7], b: Pt = [1003, 5001];
    const p = clipLineToBox([a, b], 0, 0, 500, 100000)[0]!;
    const q = clipLineToBox([b, a], 0, 0, 500, 100000)[0]!;
    expect(p[p.length - 1]).toEqual(q[0]);
    const r = clipRingToBox([[0, 0], [1000, 17], [1000, 1001], [0, 1001]], 0, 0, 500, 1001)!;
    const r2 = clipRingToBox([[1000, 1001], [0, 1001], [0, 0], [1000, 17]], 0, 0, 500, 1001)!;
    expect(r.filter((p) => p[0] === 500).sort()).toEqual(r2.filter((p) => p[0] === 500).sort());
  });

  it("two halves of a ring with a hole join into one polygon and keep the area", () => {
    const E = 100;
    const outer: Pt[] = [[20, 20], [180, 20], [180, 80], [20, 80]]; // positive
    const hole: Pt[] = [[90, 40], [90, 60], [110, 60], [110, 40]]; // negative, across the seam x=100
    expect(area2(outer) > 0n).toBe(true); expect(area2(hole) < 0n).toBe(true);
    const clipBoth = (x0: number, x1: number) => [outer, hole].map((r) => clipRingToBox(r, x0, 0, x1, E)).filter((r): r is Pt[] => !!r);
    const frags = [{ rings: clipBoth(0, 100) }, { rings: clipBoth(100, 200) }];
    const st = newStitchStats();
    const out = stitchPolygons(frags, st, { extent: E, range: [0, 0, 200, 100], layer: "t" }, {});
    expect(out).toHaveLength(1);
    expect(out[0]!.rings).toHaveLength(2);
    expect(out[0]!.fragCount).toBe(2);
    const total = out[0]!.rings.reduce((a, r) => a + area2(r), 0n);
    expect(total).toBe(area2(outer) + area2(hole));
    expect(st.failedGroups).toBe(0);
  });

  it("lines join where exactly two ends meet on a boundary, and not otherwise", () => {
    const E = 100;
    const st = newStitchStats();
    const ctx = { extent: E, range: [0, 0, 200, 100] as [number, number, number, number], layer: "t" };
    const joined = stitchLines([{ pts: [[10, 10], [100, 50]] }, { pts: [[100, 50], [190, 10]] }], st, ctx);
    expect(joined).toHaveLength(1);
    expect(joined[0]!.pts).toHaveLength(3);
    const st2 = newStitchStats();
    const three = stitchLines([{ pts: [[10, 10], [100, 50]] }, { pts: [[100, 50], [190, 10]] }, { pts: [[100, 50], [150, 90]] }], st2, ctx);
    expect(three).toHaveLength(3); // a fork is not joined
    expect(st2.unmatchedLineEnds).toBe(0);
  });
});

describe("MLT output", () => {
  it("polygons with holes and lines come back as they went in", () => {
    const bytes = encodeCell([{ name: "L", extent: 4096, features: [
      { type: "polygon", parts: [[[0, 0], [4096, 0], [4096, 4096], [0, 4096]], [[100, 100], [100, 200], [200, 200], [200, 100]]], props: { a: 1, s: "x" }, id: 7 },
      { type: "line", parts: [[[1, 1], [50, 60]]], props: { a: 2, s: "y" } }
    ] }]);
    const [t] = decodeTile(bytes);
    expect(t!.name).toBe("L"); expect(t!.extent).toBe(4096);
    const f = t!.getFeatures();
    expect(f).toHaveLength(2);
    expect(f[0]!.geometry.coordinates).toHaveLength(2);
    expect(f[0]!.properties).toMatchObject({ s: "x" });
    expect(f[1]!.geometry.coordinates[0]).toHaveLength(2);
    void encodeTile;
  });
});

describe("bake (synthetic source)", () => {
  it("stitches a building cut by a source tile boundary and writes a verifiable .equat", async () => {
    const z = 12, order = 10, E = 4096;
    const lon = 141.35, lat = 43.06;
    const n = 2 ** z, r = (lat * Math.PI) / 180;
    const x0 = Math.floor(((lon + 180) / 360) * n);
    const y0 = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
    // one square of 600 units on the boundary between x0 and x0+1, one more (and a hole) inside x0
    const square = (cx: number, cy: number, h: number): [number, number][] => [[cx - h, cy - h], [cx + h, cy - h], [cx + h, cy + h], [cx - h, cy + h]];
    const tileBytes = (tx: number): Uint8Array => {
      const off = (tx - x0) * E; // the square, in the local coordinates of tile tx
      const rings = [square(E - off, 2000, 300)];
      return encodeTile([{ name: "BldA", extent: E, features: [{ geometry: { type: "Polygon", coordinates: rings }, properties: { k: 1 } }] }]);
    };
    const src = {
      format: "mlt" as const, describe: "synthetic",
      async get(zz: number, x: number, y: number) {
        if (zz !== z || y !== y0 || (x !== x0 && x !== x0 + 1)) return null;
        return tileBytes(x);
      },
      async close() {}
    };
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "equat-bake-test-"));
    try {
      const out = path.join(dir, "t.equat");
      const w = (x0 + 1) * 360 / n - 180;
      const cy = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y0 + 2000 / E)) / n))) * 180 / Math.PI;
      const stats = await bake({ source: "synthetic", sourceOverride: src, output: out, bboxes: [[w - 0.0005, cy - 0.0003, w + 0.0005, cy + 0.0003]], orders: [order], tmpDir: dir, lat: "authalic", statsPath: path.join(dir, "stats.json") });
      const job = stats.jobs[order];
      expect(job.sourceExtent).toBe(E);
      expect(job.stitch.joinedPolygons).toBe(1);
      expect(job.stitch.failedGroups).toBe(0);
      expect(job.seamEdgesAfter).toBeLessThan(job.seamEdgesBefore);
      expect(job.bakedTiles).toBeGreaterThan(0);
      const v = await verifyBake(out, { statsPath: path.join(dir, "stats.json") });
      expect(v.lines.join("\n")).toContain("all checks passed");
      const ar = await open(out);
      try {
        const m: any = await ar.getMetadata();
        expect(m.format).toBe("mlt"); expect(m.lat).toBe("authalic"); expect(m.coverage.emptyCellsWritten).toBe(false);
        let polys = 0;
        for await (const e of ar.entries()) for (const ft of decodeTile((await ar.getTileById(e.tileId, { decompress: true }))!)) polys += ft.getFeatures().length;
        expect(polys).toBeGreaterThanOrEqual(1);
      } finally { await ar.close(); }
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
});

describe("max-z and split-order", () => {
  // two source tiles at z12; buildings (whole), a polygon over the tile edge, and a line over both tiles
  const z = 12, E = 4096, lon = 141.35, lat = 43.06;
  const n = 2 ** z, r = (lat * Math.PI) / 180;
  const x0 = Math.floor(((lon + 180) / 360) * n);
  const y0 = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
  const sq = (cx: number, cy: number, h: number): [number, number][] => [[cx - h, cy - h], [cx + h, cy - h], [cx + h, cy + h], [cx - h, cy + h]];
  const tileBytes = (tx: number): Uint8Array => {
    const off = (tx - x0) * E;
    const blds = [];
    for (let i = 0; i < 12; i++) for (let j = 0; j < 4; j++) blds.push({ geometry: { type: "Polygon" as const, coordinates: [sq(300 + i * 330, 400 + j * 1000, 60)] }, properties: { k: i } });
    return encodeTile([
      { name: "BldA", extent: E, features: blds },
      { name: "WA", extent: E, features: [{ geometry: { type: "Polygon", coordinates: [sq(E - off, 2000, 900)] }, properties: { w: 1 } }] },
      { name: "RdCL", extent: E, features: [{ geometry: { type: "LineString", coordinates: [[-off, 1500], [2 * E - off, 2600]] }, properties: { c: 1 } }] }
    ]);
  };
  const calls: number[] = [];
  const src = {
    format: "mlt" as const, describe: "synthetic",
    async get(zz: number, x: number, y: number) { calls.push(zz); if (zz > z || zz < z - 3) return null; if (zz === z && (y !== y0 || (x !== x0 && x !== x0 + 1))) return null; if (zz < z) return tileBytes(x0); return tileBytes(x); },
    async close() {}
  };
  const bboxes: [number, number, number, number][] = [[lon - 0.005, lat - 0.02, lon + 0.2, lat + 0.02]];
  const dump = async (file: string) => {
    const a = await open(file); const out = new Map<number, string>();
    try { for await (const e of a.entries()) out.set(e.tileId, Buffer.from((await a.getTileById(e.tileId, { decompress: true }))!).toString("base64")); } finally { await a.close(); }
    return out;
  };
  it("--max-z caps the source zoom, and a split bake equals the whole bake tile by tile", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "equat-split-test-"));
    try {
      const common = { source: "synthetic", sourceOverride: src, bboxes, orders: [11, 12], zOffset: 3, maxZ: z, tmpDir: dir, lat: "authalic" as const, ellipsoid: "GRS80" as const };
      calls.length = 0;
      const whole = await bake({ ...common, output: path.join(dir, "whole.equat") });
      expect(Math.max(...calls)).toBe(z); // order 12 + 3 = 15 would be 15
      expect(whole.jobs[12].sourceZoom).toBe(z);
      expect(whole.jobs[11].sourceZoom).toBe(z);
      const split = await bake({ ...common, output: path.join(dir, "split.equat"), splitOrder: 10 });
      expect(split.jobs[12].chunks).toBeGreaterThan(1);
      expect(split.jobs[11].targetCells).toBe(whole.jobs[11].targetCells);
      expect(split.jobs[12].bakedTiles).toBe(whole.jobs[12].bakedTiles);
      expect(split.jobs[12].wholeFeatures).toBe(whole.jobs[12].wholeFeatures);
      const a = await dump(path.join(dir, "whole.equat")), b = await dump(path.join(dir, "split.equat"));
      expect(b.size).toBe(a.size);
      for (const [id, v] of a) expect(b.get(id)).toBe(v);
      // by a budget of source tiles: also the same tiles, in more than one chunk,
      const budget = await bake({ ...common, output: path.join(dir, "budget.equat"), chunkTiles: 20 });
      expect(budget.jobs[12].chunks).toBeGreaterThan(1);
      const c = await dump(path.join(dir, "budget.equat"));
      expect(c.size).toBe(a.size);
      for (const [id, v] of a) expect(c.get(id)).toBe(v);
      // a byte limit cuts a chunk in two cell halves (and reads again); the tiles stay the same
      const cut = await bake({ ...common, output: path.join(dir, "cut.equat"), chunkTiles: 1000, chunkBytes: 1 });
      expect(cut.jobs[12].chunks).toBeGreaterThan(1);
      const d = await dump(path.join(dir, "cut.equat"));
      expect(d.size).toBe(a.size);
      for (const [id, v] of a) expect(d.get(id)).toBe(v);
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
});

describe("latitude and ellipsoid values", () => {
  it("rejects unknown values instead of placing tiles wrongly", () => {
    expect(() => new Healpix("authalc" as never)).toThrow(/unknown lat/);
    expect(() => new Healpix("authalic", "grs80" as never)).toThrow(/unknown ellipsoid/);
    expect(new Healpix("authalic", "GRS80").zOf(45)).toBeCloseTo(new Healpix("authalic").zOf(45), 9);
  });
});

describe("buildings are stored whole (ET SPEC 5)", () => {
  const hp = new Healpix("authalic");
  const order = 14, extent = 4096;
  it("a footprint over a cell edge goes to the cell of its centroid, uncut, with its hole", () => {
    // a cell corner near Sapporo, and a square footprint mostly inside that cell
    const c = hp.cellOf(order, hp.lonLatToNest(141.35, 43.07, order));
    const at = (u: number, v: number) => hp.tilePointLonLat(order, hp.nestOf(order, c.face, c.ix, c.iy), u, v, extent) as [number, number];
    const sq = (u0: number, u1: number, v0: number, v1: number) => [at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1)];
    const outer = sq(-100, 900, 1000, 2000), hole = sq(200, 400, 1200, 1400).reverse();
    const got = assignWhole(hp, { type: "polygon", coords: [outer, hole] }, order, extent);
    expect(got.length).toBe(1);
    expect(got[0]!.npix).toBe(hp.nestOf(order, c.face, c.ix, c.iy));
    expect(got[0]!.parts.length).toBe(2);
    expect(Math.min(...got[0]!.parts[0]!.map((p) => p[0]))).toBeLessThan(0);
    // negative coordinates survive the MLT round trip
    const tile = encodeCell([{ name: "BldA", extent, features: [{ type: "polygon", parts: got[0]!.parts, props: {} }] }]);
    const xs = decodeTile(tile)[0]!.getFeatures()[0]!.geometry.coordinates.flat().map((p) => p.x);
    expect(Math.min(...xs)).toBeLessThan(0);
  });
});

describe("a bake over the edge of a face", () => {
  it("writes a feature on both faces, whatever the chunks", async () => {
    // one polygon of 1600 units over 90 degrees east (faces 0 and 1), which is the edge of two source tiles
    const z = 10, order = 8, E = 4096, n = 2 ** z, x1 = n / 2 + n / 4, y0 = Math.floor(((1 - Math.asinh(Math.tan((50 * Math.PI) / 180)) / Math.PI) / 2) * n);
    const src = {
      format: "mlt" as const, describe: "synthetic",
      async get(zz: number, x: number, y: number) {
        if (zz !== z || y !== y0 || (x !== x1 && x !== x1 - 1)) return null;
        const a = x === x1 ? 0 : E - 800, b = x === x1 ? 800 : E;
        return encodeTile([{ name: "WA", extent: E, features: [{ geometry: { type: "Polygon", coordinates: [[[a, 1000], [b, 1000], [b, 2600], [a, 2600]]] }, properties: { k: 1 } }] }]);
      },
      async close() {}
    };
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "equat-face-test-"));
    try {
      const common = { source: "synthetic", sourceOverride: src, bboxes: [[89.8, 49.5, 90.2, 50.5]] as [number, number, number, number][], orders: [order], tmpDir: dir };
      const read = async (name: string, extra: object) => {
        const stats = await bake({ ...common, ...extra, output: path.join(dir, name) });
        const a = await open(path.join(dir, name)), area = [0, 0], tiles: string[] = [];
        try {
          for await (const t of a.tiles()) {
            const b = (await a.getTileById(t.tileId, { decompress: true }))!;
            tiles.push(`${t.tileId} ${Buffer.from(b).toString("base64")}`);
            for (const l of decodeSourceTile(b, "mlt")) for (const f of l.features) for (const r of f.parts) area[t.face]! += r.reduce((s, p, i) => { const q = r[(i + 1) % r.length]!; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;
          }
        } finally { await a.close(); }
        return { stats, area, tiles };
      };
      const whole = await read("whole.equat", {});
      expect(whole.stats.jobs[order].faceCrossingFeatures).toBe(1);
      expect(whole.area[0]).toBeGreaterThan(1e6);
      expect(Math.abs(whole.area[0]! / whole.area[1]! - 1)).toBeLessThan(0.002);
      const split = await read("split.equat", { splitOrder: 6 });
      expect(split.stats.jobs[order].chunks).toBeGreaterThan(1);
      expect(split.tiles).toEqual(whole.tiles);
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
});

describe("a bake that fails", () => {
  it("leaves no file open", async () => {
    // on Node 26 an open handle is an error when it is collected
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "equat-fail-test-"));
    const openFiles = async () => (await fs.readdir("/dev/fd")).length;
    try {
      const none = { format: "mlt" as const, describe: "empty", async get() { return null; }, async close() {} };
      const fail = () => expect(bake({ source: "empty", sourceOverride: none, output: path.join(dir, "x.equat"), bboxes: [[141.3, 43, 141.31, 43.01]], orders: [10], tmpDir: dir })).rejects.toThrow(/no tile/);
      await fail();
      const before = await openFiles();
      for (let i = 0; i < 5; i++) await fail();
      expect(await openFiles()).toBe(before);
      expect(await fs.readdir(dir)).toEqual([]);
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
});

describe("vertex error of a layer that is cut", () => {
  it("does not count the corners of the cells inside a polygon, and is judged by the size of the grid", async () => {
    // a layer of points, and a polygon over several cells; the layer to measure is not named
    const z = 12, order = 12, E = 4096, n = 2 ** z, x0 = Math.floor(((141.35 + 180) / 360) * n), y0 = Math.floor(((1 - Math.asinh(Math.tan((43.06 * Math.PI) / 180)) / Math.PI) / 2) * n);
    // the same polygon 20 times over, because one polygon in 20 is measured
    const src = {
      format: "mlt" as const, describe: "synthetic",
      async get(zz: number, x: number, y: number) {
        if (zz !== z || y !== y0 || x !== x0) return null;
        return encodeTile([
          { name: "Anno", extent: E, features: [{ geometry: { type: "Point", coordinates: [50, 2000] }, properties: { k: 1 } }] },
          { name: "WA", extent: E, features: Array.from({ length: 20 }, (_, k) => ({ geometry: { type: "Polygon" as const, coordinates: [[[200 + k, 200], [3900, 300 + k], [3800, 3900], [300, 3800]] as [number, number][]] }, properties: { k } })) }
        ]);
      },
      async close() {}
    };
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "equat-verr-test-"));
    try {
      const lon = (x: number) => ((x0 + x) / n) * 360 - 180, lat = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y0 + y)) / n))) * 180) / Math.PI;
      const statsPath = path.join(dir, "s.json"), output = path.join(dir, "v.equat");
      const stats = await bake({ source: "synthetic", sourceOverride: src, output, bboxes: [[lon(0), lat(1), lon(1), lat(0)]], orders: [order], zOffset: 0, tmpDir: dir, statsPath });
      expect(stats.errorLayer).toBe("WA");
      expect(stats.jobs[order].bakedTiles).toBeGreaterThan(20);
      expect(stats.vertexErrorM.samples).toBeGreaterThan(20);
      expect(stats.vertexErrorM.max).toBeLessThan(0.6); // a unit of order 12 is about 0.39 m
      expect((await verifyBake(output, { statsPath })).lines.join("\n")).toMatch(/PASS stats-vertex-error/);
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
});

describe("a source file on this computer", () => {
  it("gives the same tiles as any other source, and does not use the thread pool for every tile", async () => {
    // on macOS the threads of the pool can stop waking up after some millions of waits (libuv issue 5280)
    const z = 12, n = 2 ** z, x0 = Math.floor(((141.35 + 180) / 360) * n), y0 = Math.floor(((1 - Math.asinh(Math.tan((43.06 * Math.PI) / 180)) / Math.PI) / 2) * n);
    const tiles: { z: number; x: number; y: number; bytes: Uint8Array }[] = [];
    for (let dx = 0; dx < 8; dx++) for (let dy = 0; dy < 8; dy++) tiles.push({ z, x: x0 + dx, y: y0 + dy, bytes: encodeTile([
      { name: "p", extent: 4096, features: [{ geometry: { type: "Point", coordinates: [2000, 2000] }, properties: { k: dx * 8 + dy } }] }]) });
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "equat-local-test-"));
    try {
      const sorted = tiles.map((t) => ({ id: zxyToTileId(t.z, t.x, t.y), b: gzipSync(t.bytes) })).sort((a, b) => a.id - b.id);
      await fs.writeFile(path.join(dir, "order.bin"), Buffer.concat(sorted.map((t, i) => tileRecord(t.id, 0, i, t.b.length))));
      const file = path.join(dir, "src.pmtiles");
      await writePmtilesFile({ output: file, orderFile: path.join(dir, "order.bin"), count: sorted.length, read: async (_s, i) => sorted[i]!.b, dedupe: undefined, dir, memory: 1 << 22,
        metadata: {}, tileType: TileType.Mlt, tileCompression: Compression.Gzip, minZoom: z, maxZoom: z, bounds: [-180, -85, 180, 85], center: [0, 0, 0] });
      const lon = (x: number) => ((x0 + x) / n) * 360 - 180, lat = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y0 + y)) / n))) * 180) / Math.PI;
      const o = { orders: [12], zOffset: 0, bboxes: [[lon(0), lat(8), lon(8), lat(0)] as [number, number, number, number]], tmpDir: dir };
      let jobs = 0;
      const hook = createHook({ init(_id, type) { if (type === "FSREQPROMISE") jobs++; } }).enable();
      const a = await bake({ ...o, source: file, output: path.join(dir, "a.equat"), statsPath: path.join(dir, "a.json") });
      hook.disable();
      const src = { format: "mlt" as const, describe: file, async get(tz: number, x: number, y: number) { return tiles.find((t) => t.z === tz && t.x === x && t.y === y)?.bytes ?? null; }, async close() {} };
      await bake({ ...o, source: file, sourceOverride: src, output: path.join(dir, "b.equat"), statsPath: path.join(dir, "b.json") });
      expect(a.jobs[12].bakedTiles).toBe(64);
      expect(jobs).toBeLessThan(64);
      expect(manifestText(await manifestOf(path.join(dir, "a.equat")))).toBe(manifestText(await manifestOf(path.join(dir, "b.equat"))));
    } finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
});
