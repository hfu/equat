import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Compression, TileType, zxyToTileId } from "pmtiles";
import { EquatArchive, open } from "@equat/reader";
import { manifestOfDir, pack, unpack, verify, writePmtilesFile, tileRecord } from "@equat/writer";

// EqualTiles parts (ET SPEC sections 6 and 7): a large face keeps its coarse orders in face{f}.pmtiles and moves
// orders >= minOrder into face{f}-{P}-{ix}-{iy}.pmtiles.

interface Tile { z: number; x: number; y: number; text?: string }
const P = 2, M = 3, MAXZ = 4;
/** every tile of order z inside the tile (pz, px, py) */
const under = (pz: number, px: number, py: number, z: number): Tile[] => {
  const n = 1 << (z - pz), out: Tile[] = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) out.push({ z, x: px * n + i, y: py * n + j });
  return out;
};
const coarse = [0, 1, 2].flatMap((z) => under(0, 0, 0, z));
const PARTS = [[0, 0], [3, 1], [2, 3]] as const;
const partTiles = (ix: number, iy: number) => [M, MAXZ].flatMap((z) => under(P, ix, iy, z));
const fine = PARTS.flatMap(([ix, iy]) => partTiles(ix, iy));
const TOTAL = coarse.length * 2 + fine.length; // face 1 (split) and face 4 (coarse only)

let tmp: string;
let n = 0;
beforeAll(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), "equat-parts-")); });
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const fresh = (name: string) => path.join(tmp, `${name}-${n++}`);

async function archive(file: string, face: number, tiles: Tile[], ...layers: string[]): Promise<void> {
  const work = fs.mkdtempSync(path.join(tmp, "w-"));
  const sorted = tiles.map((t) => ({ ...t, id: zxyToTileId(t.z, t.x, t.y) })).sort((a, b) => a.id - b.id);
  // a few tiles are equal across archives, as sea tiles are
  const bytes = sorted.map((t) => Buffer.from(t.text ?? ((t.x + t.y) % 5 === 0 ? "sea" : `${face}/${t.z}/${t.x}/${t.y}`)));
  const orderFile = path.join(work, "order.bin");
  fs.writeFileSync(orderFile, Buffer.concat(sorted.map((t, i) => tileRecord(t.id, 0, i, bytes[i]!.length))));
  const zs = sorted.map((t) => t.z);
  await writePmtilesFile({
    output: file, orderFile, count: sorted.length, dir: work, memory: 1 << 20,
    read: async (_s, i) => bytes[i]!, dedupe: "content",
    metadata: { name: "parts test", vector_layers: layers.map((id) => ({ id, fields: {} })), healpix: { scheme: "healpix-face", face, z: "Norder", x: "ix", y: "iy", extent: 4096, tileY: "up" } },
    tileType: TileType.Mvt, tileCompression: Compression.None, minZoom: Math.min(...zs), maxZoom: Math.max(...zs),
    bounds: [-10, -10, 10, 10], center: [0, 0, 0]
  });
  fs.rmSync(work, { recursive: true });
}

const entry = (ix: number, iy: number, face = 1) => ({ face, ix, iy, file: `face${face}-${P}-${ix}-${iy}.pmtiles`, tiles: partTiles(ix, iy).length });
const catalog = (extra: Record<string, unknown> = {}) => ({
  format: "mvt", lat: "authalic", minOrder: 0, maxOrder: MAXZ, extent: 4096,
  faces: [{ face: 1, file: "face1.pmtiles", tiles: coarse.length }, { face: 4, file: "face4.pmtiles", tiles: coarse.length }],
  tiles: TOTAL, ...extra
});
const writeIndex = (dir: string, index: unknown) => fs.writeFileSync(path.join(dir, "index.json"), JSON.stringify(index));
const parts = (files = PARTS.map(([ix, iy]) => entry(ix, iy))) => ({ order: P, minOrder: M, files });

async function splitBundle(): Promise<string> {
  const dir = fresh("split");
  fs.mkdirSync(dir);
  await archive(path.join(dir, "face1.pmtiles"), 1, coarse, "roads");
  await archive(path.join(dir, "face4.pmtiles"), 4, coarse, "roads");
  for (const [ix, iy] of PARTS) await archive(path.join(dir, entry(ix, iy).file), 1, partTiles(ix, iy), "buildings");
  writeIndex(dir, catalog({ parts: parts() }));
  return dir;
}

async function wholeBundle(): Promise<string> {
  const dir = fresh("whole");
  fs.mkdirSync(dir);
  await archive(path.join(dir, "face1.pmtiles"), 1, [...coarse, ...fine], "roads", "buildings");
  await archive(path.join(dir, "face4.pmtiles"), 4, coarse, "roads");
  writeIndex(dir, catalog());
  return dir;
}

async function packed(dir: string, opts: Partial<Parameters<typeof pack>[0]> = {}): Promise<string> {
  const out = fresh("out") + ".equat";
  await pack({ inputDir: dir, output: out, ...opts });
  return out;
}

describe("parts", () => {
  it("packs every tile, byte for byte, and unpacks to the same tiles as the unsplit bundle", async () => {
    const split = await splitBundle(), whole = await wholeBundle();
    const out = await packed(split);
    const r = await verify(out, { against: split });
    expect(r.problems).toEqual([]);
    expect(r.tiles).toBe(TOTAL);
    expect((await verify(out, { against: whole })).problems).toEqual([]);
    const back = fresh("back");
    await unpack({ input: out, outputDir: back });
    expect(await manifestOfDir(back)).toEqual(await manifestOfDir(whole));
    expect(JSON.parse(fs.readFileSync(path.join(back, "index.json"), "utf8")).parts).toBeUndefined();
  });

  it("does not carry the file layout into the metadata", async () => {
    const ar = await open(await packed(await splitBundle()));
    try {
      expect(ar.getMetadata().parts).toBeUndefined();
      expect(ar.getMetadata().faces).toBeUndefined();
      expect(ar.getMetadata().tiles).toBe(TOTAL);
      expect(ar.getMetadata().vector_layers.map((l: { id: string }) => l.id)).toEqual(["roads", "buildings"]);
      expect(ar.getIndex().parts).toBeUndefined();
      expect(ar.getIndex().faces!.map((f) => f.face)).toEqual([1, 4]);
    } finally {
      await ar.close();
    }
  });

  it("hides a parts key that an older file has, also from unpack", async () => {
    const out = await packed(await wholeBundle());
    const real = EquatArchive.prototype.getMetadata;
    const spy = vi.spyOn(EquatArchive.prototype, "getMetadata").mockImplementation(function (this: EquatArchive) {
      return { ...real.call(this), parts: parts() };
    });
    try {
      const ar = await open(out);
      expect(ar.getIndex().parts).toBeUndefined();
      await ar.close();
      const back = fresh("back");
      await unpack({ input: out, outputDir: back });
      expect(JSON.parse(fs.readFileSync(path.join(back, "index.json"), "utf8")).parts).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it("differs from the unsplit bundle only in the metadata", async () => {
    const a = await open(await packed(await splitBundle())), b = await open(await packed(await wholeBundle()));
    try {
      const section = async (ar: EquatArchive, offset: number, length: number) => Buffer.from((await ar.source.getBytes(offset, length)).data);
      for (const k of ["root", "data", "leaf"] as const) {
        expect((await section(a, a.header[`${k}Offset`], a.header[`${k}Length`])).equals(await section(b, b.header[`${k}Offset`], b.header[`${k}Length`]))).toBe(true);
      }
      const { faces, ...rest } = b.getMetadata();
      expect(faces).toBeDefined();
      expect(a.getMetadata()).toEqual(rest);
    } finally {
      await a.close();
      await b.close();
    }
  });

  it("gives the same bytes whatever the order of parts.files, and with few files open at a time", async () => {
    const dir = await splitBundle();
    const first = fs.readFileSync(await packed(dir));
    writeIndex(dir, catalog({ parts: parts(parts().files.reverse()) }));
    expect(fs.readFileSync(await packed(dir)).equals(first)).toBe(true);
    expect(fs.readFileSync(await packed(dir, { maxOpenFiles: 1 })).equals(first)).toBe(true);
  });

  it("packs a split face that has no face archive", async () => {
    const dir = await splitBundle();
    fs.rmSync(path.join(dir, "face1.pmtiles"));
    writeIndex(dir, catalog({ parts: parts(), faces: [{ face: 4, file: "face4.pmtiles" }], tiles: coarse.length + fine.length }));
    const out = await packed(dir);
    const r = await verify(out, { against: dir });
    expect(r.problems).toEqual([]);
    expect(r.tiles).toBe(coarse.length + fine.length);
  });

  it("keeps fine tiles of a face that is not split, and warns", async () => {
    const dir = await splitBundle();
    await archive(path.join(dir, "face4.pmtiles"), 4, [...coarse, ...under(0, 0, 0, M)], "roads");
    writeIndex(dir, catalog({ parts: parts(), tiles: TOTAL + 64 }));
    const log: string[] = [];
    const out = await packed(dir, { log: (s) => log.push(s) });
    expect((await verify(out, { against: dir })).tiles).toBe(TOTAL + 64);
    expect(log.join("\n")).toMatch(/warning: face4\.pmtiles.*order 3/);
  });

  it("warns about a part file that the catalog does not list", async () => {
    const dir = await splitBundle();
    await archive(path.join(dir, `face1-${P}-1-1.pmtiles`), 1, partTiles(1, 1), "roads");
    const log: string[] = [];
    await packed(dir, { log: (s) => log.push(s) });
    expect(log.join("\n")).toMatch(/warning: face1-2-1-1\.pmtiles is not listed/);
  });

  describe("errors", () => {
    const fails = async (dir: string, message: RegExp) => {
      const out = fresh("bad") + ".equat";
      await expect(pack({ inputDir: dir, output: out })).rejects.toThrow(message);
      expect(fs.existsSync(out)).toBe(false);
    };
    const [ix, iy] = PARTS[1];
    const file = entry(ix, iy).file;

    it("a listed part is missing", async () => {
      const dir = await splitBundle();
      fs.rmSync(path.join(dir, file));
      await fails(dir, /face1-2-3-1\.pmtiles.*does not exist/);
      await expect(manifestOfDir(dir)).rejects.toThrow(/does not exist/);
    });
    it("a part holds a tile of another tile of order P", async () => {
      const dir = await splitBundle();
      await archive(path.join(dir, file), 1, [...partTiles(ix, iy).slice(1), { z: M, x: 0, y: 0 }], "buildings");
      await fails(dir, /face1-2-3-1\.pmtiles.*tile 1\/3\/0\/0.*does not belong/);
      await expect(manifestOfDir(dir)).rejects.toThrow(/does not belong/);
    });
    it("a part holds a tile below minOrder", async () => {
      const dir = await splitBundle();
      await archive(path.join(dir, file), 1, [...partTiles(ix, iy).slice(1), { z: P, x: ix, y: iy }], "buildings");
      await fails(dir, /tile 1\/2\/3\/1.*does not belong/);
    });
    it("a part is of another face", async () => {
      const dir = await splitBundle();
      await archive(path.join(dir, file), 4, partTiles(ix, iy), "buildings");
      await fails(dir, /says it is face 4/);
    });
    it("a part file is not named after its entry", async () => {
      const dir = await splitBundle();
      writeIndex(dir, catalog({ parts: parts([{ ...entry(ix, iy), file: "face1-2-0-0.pmtiles" }]) }));
      await fails(dir, /should be face1-2-3-1\.pmtiles/);
    });
    it("a part is listed twice", async () => {
      const dir = await splitBundle();
      writeIndex(dir, catalog({ parts: parts([...parts().files, entry(ix, iy)]) }));
      await fails(dir, /listed twice/);
    });
    it("the same tile is in the face archive and in a part", async () => {
      const dir = await splitBundle();
      await archive(path.join(dir, "face1.pmtiles"), 1, [...coarse, partTiles(ix, iy)[0]!], "roads");
      await fails(dir, /face1\.pmtiles.*tile 1\/3\/6\/2.*belongs in a part/);
    });
    it("a part has fewer tiles than the catalog says", async () => {
      const dir = await splitBundle();
      await archive(path.join(dir, file), 1, partTiles(ix, iy).slice(1), "buildings");
      await fails(dir, /face1-2-3-1\.pmtiles has 19 tiles, index\.json says 20/);
    });
    it("the total differs from the catalog (a part left out of the list)", async () => {
      const dir = await splitBundle();
      writeIndex(dir, catalog({ parts: parts(parts().files.slice(1)) }));
      await fails(dir, /index\.json says 102 tiles/);
    });
    it("parts is malformed", async () => {
      const dir = await splitBundle();
      for (const bad of [{}, { order: P, minOrder: 1, files: [] }, { order: P, minOrder: M, files: [{ ...entry(ix, iy), ix: 4 }] }]) {
        writeIndex(dir, catalog({ parts: bad }));
        await fails(dir, /index\.json: parts/);
      }
    });
  });
});
