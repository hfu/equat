import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PMTiles } from "pmtiles";
import { open } from "@equat/reader";
import { addEquatBundle } from "@equat/maplibre";
import { nodeFileSource } from "../packages/reader/src/node.js";
import { pack } from "../packages/writer/src/pack.js";
import { unpack } from "../packages/writer/src/unpack.js";
import { verify } from "../packages/writer/src/verify.js";
import { writePmtilesFile } from "../packages/writer/src/pmtilesWrite.js";
import { tileRecord } from "../packages/writer/src/tilepack.js";

let tmp: string, n = 0;
beforeAll(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), "equat-catalog-")); });
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const GRID = { scheme: "healpix-face", z: "Norder", x: "ix", y: "iy" };
/** A bundle of one tile (order 0) per face. `sections` are the healpix sections of the archives. */
async function bundle(index: Record<string, unknown>, sections: (Record<string, unknown> | undefined)[], tileType: number, meta: Record<string, unknown> = {}) {
  const dir = path.join(tmp, `b${n++}`);
  fs.mkdirSync(dir);
  for (const [face, s] of sections.entries()) {
    const orderFile = path.join(dir, "order.bin");
    fs.writeFileSync(orderFile, tileRecord(0, 0, 0, 4));
    await writePmtilesFile({
      output: path.join(dir, `face${face}.pmtiles`), orderFile, count: 1, dir, memory: 1 << 20, read: async () => Buffer.from(`til${face}`), dedupe: "none",
      metadata: { ...meta, ...(s ? { healpix: { ...s, face } } : {}) }, tileType, tileCompression: 1, minZoom: 0, maxZoom: 0, bounds: [0, 0, 90, 90], center: [0, 45, 45]
    });
    fs.rmSync(orderFile);
  }
  fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify({ faces: sections.map((_, face) => ({ face, file: `face${face}.pmtiles` })), minOrder: 0, maxOrder: 0, ...index }));
  return dir;
}
async function round(dir: string) {
  const log: string[] = [], file = `${dir}.equat`, out = `${dir}-out`;
  await pack({ inputDir: dir, output: file, log: (s) => log.push(s) });
  await unpack({ input: file, outputDir: out });
  const ar = await open(file);
  await ar.close();
  const src = await nodeFileSource(path.join(out, "face0.pmtiles"));
  const face: any = await new PMTiles(src).getMetadata();
  await src.close();
  const strip = ({ faces, tiles, bytes, ...rest }: any) => rest;
  return { ar, face, warnings: log.filter((s) => /^warning/.test(s)), index: strip(JSON.parse(fs.readFileSync(path.join(out, "index.json"), "utf8"))), source: strip(JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8"))) };
}
const VECTOR = { ...GRID, extent: 4096, tileY: "up" };

describe("a catalog survives pack and unpack", () => {
  // made up after the shapes of the published catalogs
  const dem = { ...GRID, kind: "raster-dem", encoding: "hpxd", width: 256, col: "ix", row: "iy, south first", tol: 0.5, rootOrder: 0 };
  const cases: [string, Record<string, unknown>, Record<string, unknown>, number][] = [
    ["vector", { format: "mlt", lat: "authalic", ellipsoid: "GRS80", extent: 4096, layers: ["a"], levels: { step: 2 } }, VECTOR, 6],
    ["elevation", { kind: "raster-dem", format: "hpxd", encoding: "hpxd", width: 256, lat: "authalic", units: "m", absent: [3] }, dem, 0],
    ["image of the Moon", { kind: "raster", format: "webp", width: 512, lat: "authalic", ellipsoid: "Moon" }, { ...GRID, kind: "raster", width: 512 }, 4],
    ["surfels", { kind: "surfels", format: "mlt", encoding: "surfel-block-v6", lat: "authalic" }, { ...GRID, kind: "surfels" }, 6],
    ["own name and version", { format: "mlt", lat: "authalic", extent: 4096, name: "Bundle", description: "d", version: "3", type: "overlay" }, VECTOR, 6]
  ];
  for (const [name, index, section, type] of cases) it(name, async () => {
    const r = await round(await bundle(index, [section, section], type, { name: "face name", attribution: "(c) A" }));
    expect(r.index).toEqual({ attribution: "(c) A", ...r.source });
    expect(r.ar.getIndex()).toMatchObject(r.source);
    expect(r.face.healpix).toEqual({ ...section, face: 0 });
    expect(r.face).toMatchObject({ name: "face name", attribution: "(c) A" });
    expect(r.ar.warnings).toEqual([]);
    expect("extent" in r.ar.getMetadata().equaltiles).toBe(section === VECTOR);
  });
});

describe("pack looks at what it is given", () => {
  const v = { format: "mlt", lat: "authalic", extent: 4096 };
  const no = async (index: Record<string, unknown>, s: Record<string, unknown> | undefined, re: RegExp) => {
    const dir = await bundle(index, [s], 6);
    await expect(pack({ inputDir: dir, output: `${dir}.equat` })).rejects.toThrow(re);
    expect(fs.existsSync(`${dir}.equat`)).toBe(false);
  };
  it("refuses an archive that is not on this grid", async () => {
    await no(v, undefined, /no healpix section/);
    await no(v, { ...VECTOR, scheme: "other" }, /healpix.scheme is "other"/);
  });
  it("refuses a catalog that is not on the authalic latitude", async () => {
    await no({ ...v, lat: "geodetic" }, VECTOR, /lat is "geodetic", not "authalic"/);
    await no({ ...v, lat: undefined }, VECTOR, /no lat, not "authalic"/);
  });
  it("refuses to lose the only word on whose data it is", () => no({ ...v, attributionFile: "A.txt" }, VECTOR, /no attribution/));
  it("writes the real orders and warns", async () => {
    const r = await round(await bundle({ ...v, minOrder: 3, maxOrder: 9, attribution: "A", attributionFile: "A.txt" }, [VECTOR], 6));
    expect(r.index).toMatchObject({ minOrder: 0, maxOrder: 0, attributionFile: "A.txt" });
    expect(r.warnings).toHaveLength(3);
  });
  it("drops a key of the section that differs between archives, and says so", async () => {
    const r = await round(await bundle(v, [{ ...VECTOR, note: 1 }, { ...VECTOR, note: 2 }], 6));
    expect(r.face.healpix).toEqual({ ...VECTOR, face: 0 });
    expect(r.warnings.join()).toMatch(/healpix.note differs/);
  });
});

describe("bundles that must not be drawn", () => {
  class Fake { constructor(public name: string, public opts: any) {} }
  const file = async (index: Record<string, unknown> = {}) => {
    const dir = await bundle({ format: "mlt", lat: "authalic", ...index }, [VECTOR], 6);
    await pack({ inputDir: dir, output: `${dir}.equat`, internalCompression: 1 });
    return `${dir}.equat`;
  };
  const load = async (f: string) => { const ar = await open(f); await ar.close(); return ar; };
  const archive = async (index: Record<string, unknown> = {}) => load(await file(index));
  /** An older file: `pack` no longer makes one, so the bytes of the metadata are changed (all have the same length). */
  const older = async (text: string) => {
    const f = await file(), b = fs.readFileSync(f), at = b.indexOf('"lat":"authalic"');
    expect(at).toBeGreaterThan(0);
    b.write(text, at);
    fs.writeFileSync(f, b);
    return f;
  };
  const GEODETIC = '"lat":"geodetic"', MISSING = '"old":"authalic"';
  it("the reader says what it does not know", async () => {
    const a = await archive({ kind: "future" });
    expect([a.usable, a.kind, a.body]).toEqual([false, "future", "earth"]);
    expect(a.warnings.join()).toMatch(/unknown kind "future"/);
    expect((await archive({ ellipsoid: "PLUTO" })).usable).toBe(false);
    expect((await archive({ ellipsoid: "Moon" })).body).toBe("moon");
  });
  it("a file on another latitude is not EqualTiles, but its tiles can still be taken out", async () => {
    expect(await archive()).toMatchObject({ usable: true, latitude: "authalic", warnings: [] });
    for (const [text, re] of [[GEODETIC, /lat is "geodetic", not "authalic"/], [MISSING, /no `lat`, not "authalic"/]] as const) {
      const f = await older(text), a = await load(f), log: string[] = [];
      expect([a.usable, a.latitude]).toEqual([false, "geodetic"]);
      expect(a.warnings.join()).toMatch(re);
      expect(await unpack({ input: f, outputDir: `${f}-out`, log: (s) => log.push(s) })).toMatchObject({ tiles: 1 });
      expect(log.join()).toMatch(re);
      expect((await verify(f)).ok).toBe(true);
      await expect(pack({ inputDir: `${f}-out`, output: `${f}2` })).rejects.toThrow(/not "authalic"/);
      expect(fs.existsSync(`${f}2`)).toBe(false);
    }
  });
  it("the bridge refuses them", async () => {
    const added: unknown[] = [], p = { add: (a: unknown) => added.push(a) };
    const put = (a: Awaited<ReturnType<typeof load>>) => () => addEquatBundle(p, Fake, "b", a);
    const add = async (index: Record<string, unknown>) => put(await archive(index));
    expect(await add({ kind: "future" })).toThrow(/unknown kind/);
    expect(put(await load(await older(GEODETIC)))).toThrow(/not an EqualTiles bundle/);
    expect(put(await load(await older(MISSING)))).toThrow(/not an EqualTiles bundle/);
    expect(await add({ ellipsoid: "MARS" })).toThrow(/another body/);
    expect(added).toHaveLength(0);
    (await add({ ellipsoid: "GRS80" }))();
    (await add({ ellipsoid: "WGS84" }))();
    expect(added).toHaveLength(2);
  });
});
