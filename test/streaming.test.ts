import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ExternalSorter, pack, unpack, verify, manifestOfDir, compareRows } from "@equat/writer";
import { open } from "@equat/reader";
import { makeSyntheticBundle } from "./helpers/synthetic.js";

const root = path.resolve(__dirname, "..");
const fx = path.join(root, "fixtures/osm-mlt-tahiti");
const bundle = path.join(fx, "bundle");
let tmp: string;
beforeAll(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), "equat-stream-")); });
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

async function* iter<T>(a: T[]) { yield* a; }

describe("ExternalSorter", () => {
  it("sorts across many runs with a tiny memory budget", async () => {
    const dir = fs.mkdtempSync(path.join(tmp, "s-"));
    const s = new ExternalSorter({ dir, recSize: 12, keySize: 4, memory: 12 * 100 });
    let seed = 7;
    const nums: number[] = [];
    for (let i = 0; i < 5000; i++) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      nums.push(seed);
      const r = Buffer.alloc(12);
      r.writeUInt32BE(seed, 0);
      r.writeUInt32BE(i, 4);
      await s.add(r);
    }
    const out: number[] = [];
    for await (const r of s.finish()) out.push(r.readUInt32BE(0));
    expect(out).toEqual([...nums].sort((a, b) => a - b));
    expect(fs.readdirSync(dir)).toEqual([]); // runs are removed
  });
});

describe("streaming directories", () => {
  it("builds leaf directories on the fly, and merges leaves when the root is too big", async () => {
    const out = path.join(tmp, "leaf.equat");
    const r = await pack({ inputDir: bundle, output: out, inMemoryEntries: 0, leafSize: 100, maxRootBytes: 150 });
    expect(r.entries).toBe(5809);
    expect(r.leaves).toBeGreaterThan(1);
    expect(r.leaves).toBeLessThan(59); // 5809 / 100 = 59 leaves at first; the root was too big, so leaves were joined
    const v = await verify(out, { against: bundle });
    expect(v.problems.filter((p) => !p.startsWith("warning"))).toEqual([]);
    const ar = await open(out);
    expect(ar.header.rootLength).toBeLessThanOrEqual(150);
    await ar.close();
  });

  it("gives the same tiles with dedupe off, only larger", async () => {
    const a = path.join(tmp, "dedupe.equat"), b = path.join(tmp, "nodedupe.equat");
    const ra = await pack({ inputDir: bundle, output: a });
    const rb = await pack({ inputDir: bundle, output: b, dedupe: false });
    expect(ra.contents).toBe(5544);
    expect(rb.contents).toBe(8991);
    expect(rb.bytes).toBeGreaterThan(ra.bytes);
    expect((await verify(b, { against: bundle })).ok).toBe(true);
  });

  it("matches the committed fixture file in all but the metadata", async () => {
    const out = path.join(tmp, "again.equat");
    const r = await pack({ inputDir: bundle, output: out });
    expect(r).toMatchObject({ tiles: 8991, entries: 5809, contents: 5544 });
    const split = (f: string) => {
      const b = fs.readFileSync(f), u = (o: number) => Number(b.readBigUInt64LE(o)); // offsets and lengths: SPEC section 2
      return { root: gunzipSync(b.subarray(u(8), u(8) + u(16))), rest: b.subarray(u(24) + u(32)) };
    };
    const a = split(out), b = split(path.join(fx, "osm-mlt-tahiti.equat"));
    expect(a.root.equals(b.root)).toBe(true);
    expect(a.rest.equals(b.rest)).toBe(true);
  });

  it("leaves no temp files behind, also after a failure", async () => {
    const dir = fs.mkdtempSync(path.join(tmp, "clean-"));
    await pack({ inputDir: bundle, output: path.join(dir, "x.equat") });
    expect(fs.readdirSync(dir)).toEqual(["x.equat"]);
    await expect(pack({ inputDir: path.join(tmp, "nope"), output: path.join(dir, "y.equat") })).rejects.toThrow();
    expect(fs.readdirSync(dir)).toEqual(["x.equat"]);
  });
});

describe("memory is bounded", () => {
  const cli = path.join(root, "packages/writer/dist/cli.js");
  beforeAll(() => { if (!fs.existsSync(cli)) execFileSync("npx", ["tsc", "-b", "packages/core", "packages/reader", "packages/writer"], { cwd: root }); });

  it("packs, unpacks and verifies 196,608 tiles (3 faces, many duplicates) in a 32 MiB V8 heap", async () => {
    const src = path.join(tmp, "synth");
    const n = await makeSyntheticBundle(src, { faces: [0, 1, 2], order: 8, distinct: 50_000 });
    expect(n).toBe(196608);
    const out = path.join(tmp, "synth.equat");
    // 32 MiB of old space is far less than the JS objects of 196k tiles need
    execFileSync("node", ["--max-old-space-size=32", cli, "pack", src, "-o", out, "--memory", "16"], { stdio: "pipe" });
    const ar = await open(out);
    expect(ar.header.numAddressedTiles).toBe(n);
    expect(ar.header.numTileContents).toBe(50_000);
    await ar.close();
    const un = path.join(tmp, "synth-un");
    execFileSync("node", ["--max-old-space-size=32", cli, "unpack", out, "-o", un, "--memory", "16"], { stdio: "pipe" });
    expect(fs.readdirSync(un).sort()).toEqual(["face0.pmtiles", "face1.pmtiles", "face2.pmtiles", "index.json"]);
    const problems: string[] = [];
    await compareRows(iter(await manifestOfDir(un)), iter(await manifestOfDir(src)), problems);
    expect(problems).toEqual([]);
    const v = execFileSync("node", ["--max-old-space-size=32", cli, "verify", out, "--against", src], { encoding: "utf8" });
    expect(v).toContain("OK: 196608 tiles");
  }, 240_000);
});
