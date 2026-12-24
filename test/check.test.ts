import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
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
    expect(await withIndex({ kind: "future" })).toEqual(["kind", "extent"]);
    expect(await withIndex({ kind: "surfels", extent: undefined })).toEqual([]);
    expect(await withIndex({ faces: [{ face: 10 }] })).toEqual(["faces"]);
  });

  // two tiles next to each other (order 1) with one polygon over their common edge
  const pair = async (left: [number, number][], right: [number, number][], section: object = {}) => {
    const dir = path.join(tmp, `t${n++}`), orderFile = path.join(tmp, "order.bin");
    fs.mkdirSync(dir);
    const tiles = [left, right].map((p) => gzipSync(encodeCell([{ name: "water", extent: 4096, features: [{ type: "polygon", parts: [p], props: { k: 1 } }] }] as OutLayer[])));
    const recs = tiles.map((t, i) => ({ id: zxyToTileId(1, i, 0), i, t })).sort((a, b) => a.id - b.id);
    fs.writeFileSync(orderFile, Buffer.concat(recs.map((r) => Buffer.from(tileRecord(r.id, r.i, 0, r.t.length)))));
    await writePmtilesFile({
      output: path.join(dir, "face0.pmtiles"), orderFile, count: 2, dir, memory: 1 << 20, read: async (src: number) => tiles[src]!, dedupe: "none",
      metadata: { healpix: { scheme: "healpix-face", face: 0, z: "Norder", x: "ix", y: "iy", extent: 4096, tileY: "up", ...section } }, tileType: 6, tileCompression: 2, minZoom: 1, maxZoom: 1, bounds: [0, 0, 90, 90], center: [1, 45, 45]
    });
    fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({ format: "mlt", lat: "authalic", attribution: "A", faces: [{ face: 0, file: "face0.pmtiles" }] }));
    return failed(dir);
  };
  const L: [number, number][] = [[3000, 1000], [4096, 1000], [4096, 2000], [3000, 2000]], R: [number, number][] = [[0, 1000], [900, 1000], [900, 2000], [0, 2000]];
  it("finds what is wrong in the tiles", async () => {
    expect(await pair(L, R)).toEqual([]);
    expect(await pair(L, R.map(([x, y]) => [x, y + 5]))).toEqual(["cuts"]);
    expect(await pair(L, [[0, 1000], [5000, 1000], [900, 2000], [0, 2000]])).toEqual(["range"]);
    expect(await pair(L, R, { tileY: "down" })).toEqual(["healpix"]);
    expect(await pair([...L].reverse(), R)).toContain("winding");
  });
});
