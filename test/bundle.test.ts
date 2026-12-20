import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PMTiles } from "pmtiles";
import { faceIxIyToTileId } from "@equat/core";
import { open as openArchive } from "@equat/reader";
import { nodeFileSource as nodeSource } from "../packages/reader/src/node.js";
import { PmtilesFile, compareRows, manifestOf, manifestOfDir, pack, parseManifest, unpack, verify } from "@equat/writer";

async function* iter<T>(a: T[]) { yield* a; }
const compareManifests = (a: any[], b: any[], problems: string[]) => compareRows(iter(a), iter(b), problems);

const fx = path.resolve(__dirname, "../fixtures/osm-mlt-face10");
const bundle = path.join(fx, "bundle");
let tmp: string;
const toClose: { close(): Promise<void> }[] = [];
const open = async (p: string) => { const a = await openArchive(p); toClose.push(a); return a; };
const nodeFileSource = async (p: string) => { const s = await nodeSource(p); toClose.push(s); return s; };
beforeAll(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), "equat-")); });
afterAll(async () => { await Promise.all(toClose.map((c) => c.close())); fs.rmSync(tmp, { recursive: true, force: true }); });

describe("fixtures", () => {
  it("manifest in the repo matches the original 12-file bundle (8991 tiles, as index.json says)", async () => {
    const rows = await manifestOfDir(bundle);
    expect(rows.length).toBe(8991);
    const problems: string[] = [];
    await compareManifests(rows, parseManifest(fs.readFileSync(path.join(fx, "tiles.tsv"), "utf8")), problems);
    expect(problems).toEqual([]);
  });
  it("the committed .equat verifies against the manifest", async () => {
    const r = await verify(path.join(fx, "osm-mlt-face10.equat"), { manifest: path.join(fx, "tiles.tsv"), against: bundle });
    expect(r.problems.filter((p) => !p.startsWith("warning"))).toEqual([]);
    expect(r.ok).toBe(true);
  });
});

describe("acceptance 1: pack -> unpack keeps every tile byte-for-byte", () => {
  it("round-trips", async () => {
    const out = path.join(tmp, "a.equat");
    const res = await pack({ inputDir: bundle, output: out });
    expect(res.tiles).toBe(8991);
    expect((await verify(out, { against: bundle })).ok).toBe(true);
    const dir = path.join(tmp, "unpacked");
    await unpack({ input: out, outputDir: dir });
    expect(fs.readdirSync(dir).sort()).toEqual(["face10.pmtiles", "index.json"]);
    const a = await manifestOfDir(bundle), b = await manifestOfDir(dir);
    const problems: string[] = [];
    await compareManifests(b, a, problems);
    expect(problems).toEqual([]);
    const idx = JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8"));
    expect(idx).toMatchObject({ lat: "authalic", format: "mlt", minOrder: 4, maxOrder: 12, extent: 4096, tiles: 8991 });
    // the unpacked face opens with the unmodified PMTiles reader
    const pm = new PMTiles(await nodeFileSource(path.join(dir, "face10.pmtiles")));
    expect((await pm.getMetadata() as any).healpix.face).toBe(10);
  });
  it("also round-trips with no internal compression", async () => {
    const out = path.join(tmp, "b.equat");
    await pack({ inputDir: bundle, output: out, internalCompression: 1 });
    expect((await verify(out, { against: bundle })).ok).toBe(true);
  });
  it("also round-trips through leaf directories (small root forced)", async () => {
    const out = path.join(tmp, "c.equat");
    const res = await pack({ inputDir: bundle, output: out, maxRootBytes: 1500 });
    expect(res.leaves).toBeGreaterThan(1);
    const ar = await open(out);
    expect(ar.header.leafLength).toBeGreaterThan(0);
    await ar.close();
    expect((await verify(out, { against: bundle })).ok).toBe(true);
  });
});

describe("acceptance 2: reader returns the same bytes as pmtiles.js on the original face files", () => {
  it("every tile", async () => {
    const ar = await open(path.join(fx, "osm-mlt-face10.equat"));
    const pm = new PMTiles(await nodeFileSource(path.join(bundle, "face10.pmtiles")));
    const raw = await PmtilesFile.open(path.join(bundle, "face10.pmtiles"));
    toClose.push(raw);
    const tiles: any[] = [];
    for await (const t of raw.tiles()) tiles.push(t);
    expect(tiles.length).toBe(8991);
    let n = 0;
    for (const t of tiles) {
      const mine = await ar.getTile(10, t.z, t.x, t.y, { decompress: true });
      const theirs = await pm.getZxy(t.z, t.x, t.y);
      expect(mine).toBeDefined();
      expect(Buffer.compare(Buffer.from(mine!), Buffer.from(theirs!.data))).toBe(0);
      // stored bytes are identical too
      const stored = await ar.getTile(10, t.z, t.x, t.y);
      expect(Buffer.compare(Buffer.from(stored!), Buffer.from(await raw.tileBytes(t)))).toBe(0);
      n++;
    }
    expect(n).toBe(8991);
  });
  it("returns undefined for tiles that are not in the file", async () => {
    const ar = await open(path.join(fx, "osm-mlt-face10.equat"));
    expect(await ar.getTile(9, 4, 0, 0)).toBeUndefined(); // face not in mask
    expect(await ar.getTile(10, 3, 0, 0)).toBeUndefined(); // order below minOrder
    expect(await ar.getTile(10, 12, 4095, 4095)).toBeUndefined();
  });
  it("getIndex returns the EqualTiles index shape", async () => {
    const ar = await open(path.join(fx, "osm-mlt-face10.equat"));
    const idx = ar.getIndex();
    expect(idx).toMatchObject({ lat: "authalic", format: "mlt", minOrder: 4, maxOrder: 12, extent: 4096, layers: ["earth", "landuse", "water", "roads"] });
    expect(idx.faces).toEqual([{ face: 10, file: "face10.pmtiles", tiles: 8991, bytes: 3133070 }]);
    expect(idx).not.toHaveProperty("equaltiles");
    expect(ar.warnings).toEqual([]);
    expect(ar.latitude).toBe("authalic");
  });
  it("tile ids in the file are sorted and use the equat numbering", async () => {
    const ar = await open(path.join(fx, "osm-mlt-face10.equat"));
    let last = -1;
    for await (const t of ar.tiles()) {
      expect(t.tileId).toBeGreaterThan(last);
      last = t.tileId;
      expect(t.tileId).toBe(faceIxIyToTileId(t.face, t.order, t.ix, t.iy));
    }
    expect((await manifestOf(path.join(fx, "osm-mlt-face10.equat"))).length).toBe(8991);
  });
});

describe("acceptance 4: PMTiles readers refuse .equat", () => {
  it("fails with Wrong magic number", async () => {
    const pm = new PMTiles(await nodeFileSource(path.join(fx, "osm-mlt-face10.equat")));
    await expect(pm.getHeader()).rejects.toThrow(/Wrong magic number/);
    await expect(pm.getZxy(4, 0, 0)).rejects.toThrow(/Wrong magic number/);
  });
});
