import { bake } from "./bake.js";
import { verifyBake } from "./verify.js";
import { checkBundle } from "./check.js";
import type { BBox } from "./healpix.js";

export const BAKE_USAGE = `  equat bake <source> -o <file.equat> --bbox w,s,e,n[;w,s,e,n] --orders 11-14
             [--z-offset 2] [--max-z N] [--split-order P | --chunk-tiles N [--chunk-bytes MiB]] [--ellipsoid WGS84|GRS80] [--source-format mvt|mlt] [--lat authalic|geodetic] [--extent 4096]
             [--concurrency 6] [--cache <dir>] [--write-empty] [--stats <stats.json>]
             [--error-layer BldA] [--whole-layers BldA,building,buildings] [--attribution <text>] [--tmp-dir <dir>] [--memory <MiB>]
             Features of --whole-layers are not cut (buildings, ET SPEC 5); --whole-layers , cuts everything.
             <source> is a PMTiles file or URL, or a template such as https://host/{z}/{x}/{y}
             SOURCE_DATE_EPOCH fixes the time written in the file, for a repeatable output
  equat bake-verify <file.equat> [--bbox ...] [--stats <stats.json>] [--require-all]
  equat check <bundle-dir|file.equat|url> [--max-tiles 2000] [--whole-layers buildings,...]
             Checks a bundle in either form against the rules of the EqualTiles SPEC
`;

const VALUE = ["o", "bbox", "orders", "z-offset", "max-z", "split-order", "chunk-tiles", "chunk-bytes", "source-format", "lat", "ellipsoid", "extent", "concurrency", "cache", "stats", "error-layer", "whole-layers", "attribution", "tmp-dir", "memory", "name", "max-tiles"];

function parse(argv: string[]) {
  const pos: string[] = [], opt: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-o") opt.o = argv[++i]!;
    else if (a.startsWith("--")) opt[a.slice(2)] = VALUE.includes(a.slice(2)) ? argv[++i]! : true;
    else pos.push(a);
  }
  return { pos, opt };
}
const boxes = (s: string): BBox[] => s.split(";").map((b) => b.split(",").map(Number) as BBox);
function orders(s: string): number[] {
  return s.split(",").flatMap((p) => { const m = /^(\d+)-(\d+)$/.exec(p); return m ? Array.from({ length: +m[2]! - +m[1]! + 1 }, (_, i) => +m[1]! + i) : [Number(p)]; });
}

/** Runs `bake` or `bake-verify`. Returns the exit code. */
export async function bakeMain(cmd: string, args: string[]): Promise<number> {
  const { pos, opt } = parse(args);
  const log = (s: string) => console.error(s);
  const str = (k: string) => (typeof opt[k] === "string" ? (opt[k] as string) : undefined);
  if (cmd === "bake") {
    if (!pos[0] || !str("o") || !str("bbox") || !str("orders")) { console.error(BAKE_USAGE); return 2; }
    await bake({
      source: pos[0], output: str("o")!, bboxes: boxes(str("bbox")!), orders: orders(str("orders")!),
      zOffset: str("z-offset") ? Number(str("z-offset")) : undefined, maxZ: str("max-z") ? Number(str("max-z")) : undefined, splitOrder: str("split-order") ? Number(str("split-order")) : undefined, chunkTiles: str("chunk-tiles") ? Number(str("chunk-tiles")) : undefined, chunkBytes: str("chunk-bytes") ? Number(str("chunk-bytes")) * 1048576 : undefined,
      sourceFormat: str("source-format") as "mvt" | "mlt" | undefined,
      lat: str("lat") as "authalic" | "geodetic" | undefined, ellipsoid: str("ellipsoid") as "WGS84" | "GRS80" | undefined,
      extent: str("extent") ? Number(str("extent")) : undefined,
      concurrency: str("concurrency") ? Number(str("concurrency")) : undefined,
      cacheDir: str("cache"), tmpDir: str("tmp-dir"), memory: str("memory") ? Number(str("memory")) * 1048576 : undefined,
      writeEmpty: !!opt["write-empty"], statsPath: str("stats"), errorLayer: str("error-layer"), wholeLayers: str("whole-layers")?.split(",").filter(Boolean), attribution: str("attribution"), name: str("name"), log
    });
    return 0;
  }
  if (!pos[0]) { console.error(BAKE_USAGE); return 2; }
  if (cmd === "check") {
    const r = await checkBundle(pos[0], { maxTiles: str("max-tiles") ? Number(str("max-tiles")) : undefined, wholeLayers: str("whole-layers")?.split(",").filter(Boolean) });
    for (const l of r.lines) console.log(l);
    return r.ok ? 0 : 1;
  }
  const r = await verifyBake(pos[0], { bboxes: str("bbox") ? boxes(str("bbox")!) : undefined, statsPath: str("stats"), allowEmpty: opt["require-all"] ? false : undefined });
  for (const l of r.lines) console.log(l);
  return r.ok ? 0 : 1;
}
