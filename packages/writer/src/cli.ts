#!/usr/bin/env node
import { pack, unpack, verify, show, equatRows } from "./index.js";
import { rowToLine } from "./util.js";
import { compressionFromName } from "./util.js";

const USAGE = `equat: EqualTiles Package tool (experimental)

  equat pack   <bundle-dir> -o <file.equat> [--compression gzip|none|brotli] [--bbox w,s,e,n]
               [--tmp-dir <dir>] [--memory <MiB>]
  equat unpack <file.equat> -o <dir> [--tmp-dir <dir>] [--memory <MiB>]
  equat verify <file.equat> [--against <bundle-dir>] [--manifest <tiles.tsv>]
  equat show   <file.equat|url> [--hashes]
  equat check  <bundle-dir|file.equat|url> [--max-tiles <n>]   rules of the EqualTiles SPEC
  equat bake / bake-verify: see packages/bake (run \`equat bake\` for the options)
`;

function parse(argv: string[]): { pos: string[]; opt: Record<string, string | true> } {
  const pos: string[] = [];
  const opt: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "-o") opt.o = argv[++i]!;
    else if (a.startsWith("--")) {
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith("-") && ["compression", "bbox", "against", "manifest", "tmp-dir", "memory"].includes(a.slice(2))) opt[a.slice(2)] = argv[++i]!;
      else opt[a.slice(2)] = true;
    } else pos.push(a);
  }
  return { pos, opt };
}

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2);
  const { pos, opt } = parse(rest);
  const log = (s: string) => console.error(s);
  if (cmd === "bake" || cmd === "bake-verify" || cmd === "check") {
    const mod = "@equat/bake";
    const { bakeMain } = (await import(mod)) as { bakeMain(c: string, a: string[]): Promise<number> };
    return bakeMain(cmd, rest);
  }
  switch (cmd) {
    case "pack": {
      if (!pos[0] || typeof opt.o !== "string") break;
      const bbox = typeof opt.bbox === "string" ? (opt.bbox.split(",").map(Number) as [number, number, number, number]) : undefined;
      await pack({
        inputDir: pos[0], output: opt.o, bbox, log,
        internalCompression: typeof opt.compression === "string" ? compressionFromName(opt.compression) : undefined,
        tmpDir: opt["tmp-dir"] as string | undefined, memory: opt.memory ? Number(opt.memory) * 1048576 : undefined
      });
      return 0;
    }
    case "unpack": {
      if (!pos[0] || typeof opt.o !== "string") break;
      await unpack({ input: pos[0], outputDir: opt.o, log, tmpDir: opt["tmp-dir"] as string | undefined, memory: opt.memory ? Number(opt.memory) * 1048576 : undefined });
      return 0;
    }
    case "verify": {
      if (!pos[0]) break;
      const r = await verify(pos[0], { against: opt.against as string | undefined, manifest: opt.manifest as string | undefined });
      for (const p of r.problems) console.log(p);
      console.log(r.ok ? `OK: ${r.tiles} tiles` : "FAILED");
      return r.ok ? 0 : 1;
    }
    case "show": {
      if (!pos[0]) break;
      if (opt.hashes) {
        process.stdout.write("# face\torder\tix\tiy\tsha256\tbytes\n");
        for await (const r of equatRows(pos[0])) process.stdout.write(rowToLine(r) + "\n");
      }
      else console.log(await show(pos[0]));
      return 0;
    }
  }
  console.error(USAGE);
  return 2;
}

main().then((c) => process.exit(c), (e) => { console.error(`error: ${e.message ?? e}`); process.exit(1); });
