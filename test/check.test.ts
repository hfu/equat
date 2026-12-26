import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deflateRawSync, gzipSync } from "node:zlib";
import { checkBundle } from "../packages/bake/src/check.js";
import { encodeCell, type OutLayer } from "../packages/bake/src/encode.js";
import { writePmtilesFile } from "../packages/writer/src/pmtilesWrite.js";
import { tileRecord } from "../packages/writer/src/tilepack.js";
import { zxyToTileId } from "pmtiles";

const root = path.resolve(__dirname, "..");
const tahiti = path.join(root, "fixtures/osm-mlt-tahiti");
let tmp: string, n = 0;
beforeAll(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), "equat-check-")); });
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const failed = async (input: string) => (await checkBundle(input, { maxTiles: 300 })).lines.filter((l) => /^FAIL/.test(l)).map((l) => l.split(/[ :]/)[1]);

describe("equat check", () => {
  it("passes the fixtures in both forms", async () => {
    for (const f of [path.join(tahiti, "bundle"), path.join(tahiti, "osm-mlt-tahiti.equat"), path.join(root, "fixtures/sapporo/sapporo-station.equat")]) expect(await failed(f)).toEqual([]);
  });

  it("finds what is wrong in a catalog", async () => {
    const good = JSON.parse(fs.readFileSync(path.join(tahiti, "bundle/index.json"), "utf8"));
    const withIndex = async (change: Record<string, unknown>) => {
      const dir = path.join(tmp, `c${n++}`);
      fs.mkdirSync(dir);
      fs.symlinkSync(path.join(tahiti, "bundle/face10.pmtiles"), path.join(dir, "face10.pmtiles"));
      fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({ ...good, ...change }));
      return failed(dir);
    };
    expect(await withIndex({ lat: "geocentric", ellipsoid: "PLUTO", format: "mvt", extent: 512, maxOrder: 13, tiles: 5 })).toEqual(["latitude", "ellipsoid", "extent", "format", "orders", "tiles"]);
    expect(await withIndex({ lat: undefined })).toEqual(["latitude"]);
    expect(await withIndex({ lat: "geodetic" })).toEqual(["latitude"]);
    expect(await withIndex({ kind: "future" })).toEqual(["kind", "extent"]);
    expect(await withIndex({ kind: "surfels", extent: undefined })).toEqual([]);
    expect(await withIndex({ faces: [{ face: 10 }] })).toEqual(["faces"]);
  });

  const write = async (tiles: { z: number; x: number; y: number; t: Uint8Array }[], index: object, section: object, tileType: number, tileCompression: number) => {
    const dir = path.join(tmp, `t${n++}`), orderFile = path.join(tmp, "order.bin");
    fs.mkdirSync(dir);
    const recs = tiles.map(({ z, x, y, t }, i) => ({ id: zxyToTileId(z, x, y), i, t })).sort((a, b) => a.id - b.id);
    fs.writeFileSync(orderFile, Buffer.concat(recs.map((r) => Buffer.from(tileRecord(r.id, r.i, 0, r.t.length)))));
    await writePmtilesFile({
      output: path.join(dir, "face0.pmtiles"), orderFile, count: tiles.length, dir, memory: 1 << 20, read: async (src: number) => tiles[src]!.t, dedupe: "none",
      metadata: { healpix: { scheme: "healpix-face", face: 0, z: "Norder", x: "ix", y: "iy", ...section } }, tileType, tileCompression, minZoom: 0, maxZoom: Math.max(3, ...tiles.map((t) => t.z)), bounds: [0, 0, 90, 90], center: [1, 45, 45]
    });
    fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({ lat: "authalic", attribution: "A", ...index, faces: [{ face: 0, file: "face0.pmtiles" }] }));
    return failed(dir);
  };
  const layer = (name: string, type: string, parts: [number, number][][], props: object) => gzipSync(encodeCell([{ name, extent: 4096, features: [{ type, parts, props }] }] as OutLayer[]));
  // two tiles next to each other (order 1) with one polygon over their common edge
  const pair = (left: [number, number][], right: [number, number][], section: object = {}) =>
    write([left, right].map((p, x) => ({ z: 1, x, y: 0, t: layer("water", "polygon", [p], { k: 1 }) })), { format: "mlt" }, { extent: 4096, tileY: "up", ...section }, 6, 2);
  const L: [number, number][] = [[3000, 1000], [4096, 1000], [4096, 2000], [3000, 2000]], R: [number, number][] = [[0, 1000], [900, 1000], [900, 2000], [0, 2000]];
  it("finds what is wrong in the tiles", async () => {
    expect(await pair(L, R)).toEqual([]);
    expect(await pair(L, R.map(([x, y]) => [x, y + 5]))).toEqual(["cuts"]);
    expect(await pair(L, [[0, 1000], [5000, 1000], [900, 2000], [0, 2000]])).toEqual(["range"]);
    expect(await pair(L, R, { tileY: "down" })).toEqual(["healpix"]);
    expect(await pair([...L].reverse(), R)).toContain("winding");
  });

  it("looks at the trees of a buildings bundle", async () => {
    const trees = (ground: string) => write([{ z: 1, x: 0, y: 0, t: layer("trees", "point", [[[10, 20], [30, 40], [50, 60]]], { kind: 1, h: 7.5, d: 3, ground }) }], { format: "mlt", layers: ["buildings", "trees"] }, { extent: 4096, tileY: "up" }, 6, 2);
    expect(await trees("12.5,,13")).toEqual([]);
    expect(await trees("12.5,13")).toEqual(["trees"]);
  });

  it("compares the orders with levels.step and overview", async () => {
    const box: [number, number][] = [[10, 10], [90, 10], [90, 90], [10, 90]];
    const at = (orders: number[], index: object, name = "water", type = "polygon") => write(
      orders.map((z) => ({ z, x: 0, y: 0, t: layer(z < 2 ? name : "roads", z < 2 ? type : "line", [box], { k: 1 }) })), { format: "mlt", minOrder: orders[0], maxOrder: orders.at(-1), ...index }, { extent: 4096, tileY: "up" }, 6, 2);
    expect(await at([0, 2, 4], { levels: { step: 2 } })).toEqual([]);
    expect(await at([2, 6], { levels: { step: 4 } })).toEqual([]);
    expect(await at([1, 2, 3], { levels: { step: 1 } })).toEqual([]);
    expect(await at([0, 2, 3, 4], { levels: { step: 2 } })).toEqual(["levels"]); // never read
    expect(await at([0, 4], { levels: { step: 2 } })).toEqual(["levels"]); // promised, not there
    expect(await at([0, 3], { levels: { step: 2 } })).toEqual(["levels"]);
    for (const step of [0, -2, 1.5, "2", null]) expect(await at([0, 2], { levels: { step } })).toEqual(["levels"]);
    expect(await at([0, 2, 4], { levels: { zoomOffset: 1 } })).toEqual([]); // a gap without `step` is only a note
    const step = { levels: { step: 2 } };
    expect(await at([0, 2, 4], { ...step, overview: { orders: [0], from: 2 } })).toEqual([]);
    expect(await at([0, 2, 4], { ...step, overview: { orders: [0, 2], from: 2 } })).toContain("overview");
    expect(await at([0, 2, 4], { ...step, overview: { orders: [1], from: 2 } })).toEqual(["overview"]);
    expect(await at([0, 2, 4], { ...step, overview: { orders: [0] } })).toEqual(["overview"]);
    expect(await at([0, 2, 4], { ...step, overview: { orders: [0], from: 2 } }, "water", "line")).toEqual(["overview-tiles"]);
    expect(await at([0, 2, 4], { ...step, overview: { orders: [0], from: 2, layers: ["earth"] } })).toEqual(["overview-tiles"]);
  });

  it("tells about orders without tiles", async () => {
    const good = JSON.parse(fs.readFileSync(path.join(tahiti, "bundle/index.json"), "utf8")), dir = path.join(tmp, `c${n++}`);
    fs.mkdirSync(dir);
    fs.symlinkSync(path.join(tahiti, "bundle/face10.pmtiles"), path.join(dir, "face10.pmtiles"));
    fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({ ...good, levels: undefined }));
    const r = await checkBundle(dir, { maxTiles: 50 });
    expect(r.ok).toBe(true);
    expect(r.lines.filter((l) => /^NOTE levels/.test(l))).toHaveLength(1);
    fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({ ...good, faces: [{ ...good.faces[0], tiles: 1 }] }));
    const q = await checkBundle(dir, { maxTiles: 50 });
    expect(q.ok).toBe(true);
    expect(q.lines.filter((l) => /^NOTE/.test(l) && /not 1\)/.test(l))).toHaveLength(1);
  });

  it("looks at the headers and ancestors of hpxd elevation tiles", async () => {
    const dem = (tiles: [number, number, number, number[]?][], index: object = {}) => write(
      // version, flags, tol, width (16 bit), height step, gap, then one residual
      tiles.map(([z, x, y, head = [4, 0, 0, 0, 2, 0, 2]]) => ({ z, x, y, t: deflateRawSync(Uint8Array.from([72, 68, ...head, 0])) })),
      { kind: "raster-dem", format: "hpxd", encoding: "hpxd-v4", width: 512, minOrder: 0, maxOrder: 3, rootOrder: 1, orderStep: 2, ...index }, { kind: "raster-dem", encoding: "hpxd-v4", width: 512 }, 0, 1);
    expect(await dem([[0, 0, 0], [1, 1, 0], [3, 5, 2]])).toEqual([]);
    expect(await dem([[0, 0, 0], [1, 1, 0], [3, 1, 2]])).toEqual(["hpxd-ancestors"]);
    expect(await dem([[0, 0, 0], [1, 1, 0], [3, 5, 2, [4, 0, 0, 0, 1, 0, 2]]])).toEqual(["hpxd-tiles"]);
    expect(await dem([[0, 0, 0], [1, 1, 0], [3, 5, 2, [9, 0, 0, 0, 2, 0, 2]]])).toEqual(["hpxd-tiles"]);
    expect(await dem([[0, 0, 0], [1, 1, 0], [3, 5, 2, [4, 0, 0, 0, 2, 0, 9]]])).toEqual(["hpxd-tiles"]);
    expect(await dem([[0, 0, 0], [1, 1, 0], [2, 2, 1], [3, 5, 2]])).toContain("hpxd-orders");
    expect(await dem([[0, 0, 0], [1, 1, 0], [3, 5, 2]], { encoding: "hpxd" })).toEqual(["hpxd-catalog"]);
  });
});
